# Editing a Resume or Site on Its Page — Implementation Plan

**Goal:** The person opens a finished resume or site in the admin app, sees it as it looks, clicks a text, changes it, and saves. The PDF or the public page then shows the change. No AI call is made.

**Architecture:** Every resume and every site gets its own stored content with a revision number and earlier versions. The admin app holds one draft in the browser; the server turns a draft into marked HTML, and only Save writes. A saved resume is rendered to PDF again; a saved site is built again from its own content.

**Read first:** `CLAUDE.md`, then the code named in each stage. Written against `main` at 1ce236a. Re-read against the code before building; line numbers drift.

**Related plans:** [building order](2026-12-18-build-order.md), [refining by chat](2026-12-18-refining-by-chat.md), [choosing documents](2026-12-18-choosing-documents.md). Where they meet, **this plan holds the rules** (see "The rules all three plans follow"); the others point here.

The decisions marked **SETTLED** were open when this plan was written and were settled on 2026-12-18, all as it recommended. What another answer would change is kept beside each, in case one is taken back.

---

## What the app does today

- **A resume** is a row with `tailored_content` (JSON written by the model: `summary`, `experience[{company,title,start_date,end_date,bullets}]`, `skills`, `education`, `certifications`, `projects`, `publications`, `awards`, `languages`; no `volunteer`) and a PDF at `resumes/<user>/[general/]<id>.pdf`. The name and contact lines are **not** in the row: the worker takes them from the profile as it renders (`worker._generate_resume`), and takes the hand-made grouping of employers from `profile.data["experience"]`. (A model sometimes adds a `basics` of its own; it is stored and never printed. Seen on 2026-12-18.) Nothing ever renders a stored resume again.
- **A site** is a row with no content at all, and a folder of static files. A targeted site's tailored profile exists only in the worker's memory and is gone after the build. A portfolio is the profile as it was at `generated_at`.
- There is no page for one resume or one site: two lists with dialogs (`pages/resumes.tsx`, `pages/sites.tsx`). Resumes: Download, Delete. Sites: Visit, Retry (failed only), Delete (targeted only), Regenerate (portfolio).
- `docs/superpowers/specs/2026-03-31-phase3a-sites-generator-wiring-design.md` says targeted sites are immutable once made, so that a shared link never changes. This plan changes that: see SETTLED 3.

## What the person sees and does

1. On Resumes or Sites, each finished row has **Open**. It leads to `/app/resumes/:id` or `/app/sites/:id`.
2. The page shows the resume or site as it looks, in its own theme. A line above says what it is, when it was made, and for a resume how many pages the PDF has.
3. Moving over a text shows a thin outline; clicking puts the cursor in it. Enter in a bullet starts the next bullet. Escape undoes the current text.
4. A strip above the page shows the buttons for the text that has the cursor: a bullet, a skill or an entry can be added below, moved up, moved down and removed, a whole section removed. A section that is empty has an **Add** button at its place. Every change can be undone and redone.
5. A date is edited as it was typed (`2015-03`), and is shown formatted again when the cursor leaves it.
6. A bar at the foot says "Not saved yet" with **Save** and **Discard**. For a site, and for the resume the portfolio offers for download (`on_portfolio`), the button says **Save and publish**: the public file changes at once. Leaving the page, a reload and an expired sign-in keep the draft in this tab.
7. After Save a resume says "Updating the PDF…", then the new page count. If it is longer than was asked for, the page says so ("3 pages; you asked for 2") and shortens nothing by itself.
8. A site says "Publishing…" until the new build is there. Until then visitors see the old page.
9. **Earlier versions** lists what the content was before each save, newest first, at most 20, each with a look and **Put back**.
10. Changing the profile later does not touch the text: the resume says "Made before your last profile change" as today. **Regenerate** on a portfolio, and **Make again** on a targeted site, replace the person's own changes; when there are any, the dialog says so first, and the old content is kept as an earlier version.

What cannot be edited on the page: what the theme writes itself (section titles, "Obtained:", the copyright line), the photo, the line naming the job posting, and fields the theme does not print (for example awards on a targeted site). The page does not show them, so there is nothing to click. A position's `location` and a project's `url` are printed but are not fields `section_rules` knows: they get no mark, or an edit would be lost without a word.

**SETTLED 1: editing is in the page itself,** not in a form beside it. (A form instead: stages E1 and E4 stay as they are without the marks; the browser parts of E2, E3 and E5 become a form (the pattern of `components/profile/entry-form.tsx`) next to the same view.)

**SETTLED 2: an edit on the portfolio stays on the portfolio,** and the profile keeps its text. (Into the profile instead: E5's Save for `type == "portfolio"` sends the changed sections to `PUT /api/profile/sections/:section` and then regenerates; nothing is stored in `sites.content` for portfolios. The rest is unchanged.)

**SETTLED 3: an edited targeted site keeps its address,** and visitors see the new text only after Save and publish. (The old rule instead: Save on a targeted site makes a new site row with a new slug and leaves the first; E5 only.)

## The rules all three plans follow

1. **Own content.** What a resume or site shows is its own content. Editing it never changes the profile, and a profile change never changes it.
2. **One draft.** The editor and the chat change the same draft, in the browser. Nothing is stored and nothing is published until Save.
3. **One writer at a time in the page.** While the chat answers, the page cannot be edited (Stop ends the wait). So an answer is always about the draft it was asked of.
4. **Save names its revision.** `PUT …/content` carries the `revision` the page opened with. Another revision is stored by now: 409, nothing written, the draft stays. The stored content already equals the draft: success, nothing written (so a save whose answer was lost can be sent again).
5. **A version before every replacement.** Save, Put back, Regenerate and Make again store the content they replace, in the same transaction. Newest 20 for each resume or site. These versions have nothing to do with the profile's versions.
6. **Never sent to a model, never printed:** `employer_group`. `employers.strip_groups` before a prompt, `with_groups_from` after it, as today.
7. **No rewriting behind the person's back.** A save makes no AI call; a resume that has become too long is not trimmed.

## Data

Migration **014** (stage E1, both tables, so that no later stage of this plan needs one). Every new column is nullable or has a default; no row is rewritten.

| Table | Column | Meaning |
|---|---|---|
| `resumes` | `revision` int, default 0 | +1 with every stored change of the content |
| `resumes` | `pdf_revision` int, default 0 | the revision the PDF on disk shows |
| `resumes` | `content_saved_at` timestamptz, null | the last save by the person; null: none |
| `resumes` | `render_asked_at` timestamptz, null | when a new PDF was last asked for |
| `resumes` | `render_error` text, null | why the last new PDF failed, a sentence |
| `sites` | `content` jsonb, null | what the site was built from: the shape of a profile, after tailoring, with `employer_group`, without `basics.photo` |
| `sites` | `revision` int, default 0; `content_saved_at` timestamptz, null | as above |
| `sites` | `build_from` varchar(10), default `'profile'` | `'content'`: the next build uses `content` and makes no AI call |
| new `output_versions` | `id`, `user_id` (cascade), `resume_id` null (cascade), `site_id` null (cascade), `content` jsonb, `revision` int, `reason` text, `created_at` | a check constraint: exactly one of the two ids. Index on each id with `created_at`. Reasons: `edit`, `chat`, `put_back`, `again` |

The resume's own content stays in `resumes.tailored_content`. From E1 on the worker also puts `basics` (name, title, email, phone, location, linkedin, website) and each position's `employer_group` into it. No column is needed for that.

**Downgrade 014** drops the table and the columns: own changes to sites are lost; resumes keep their last text. The older image runs with 014 applied (it reads none of it).

### Resumes and sites already made

- **Resume with `tailored_content`:** can be opened and edited. What a model wrote was never checked (`parse_resume_content` is a bare `json.loads`), so it goes through `normalise` (stage E1) when it is read. `basics` and the grouping are taken from the profile as it is now and stored with the first save.
- **Resume without it** (failed): Open is not offered.
- **Site without `content`** (everything made before E1 is deployed): Open shows one sentence and one button, since the text cannot be had back from the database. Portfolio: "Regenerate it once to be able to edit it." Targeted: "Make it again to be able to edit it. Its text will be written anew." Its public page stays as it is until then.
- Nothing is regenerated by the migration or by the deploy.

## Model calls and cost

None for viewing, editing, saving, Put back or rendering. **Make again** on a targeted site costs what making it cost: one tailoring call, two if the first answer is not JSON.

## API

| Call | What it does |
|---|---|
| `GET /api/resumes/:id/content` | `{content, revision, pdf_revision, render_error, pages, page_target, public}`; 409 while it is being made, 404 when there is no content |
| `POST /api/resumes/:id/view` `{content}` | `{html}`: the draft as HTML with marks. Stores nothing. 422 with `{loc,msg}` for a content of the wrong shape |
| `PUT /api/resumes/:id/content` `{revision, content, reason}` | Save; `reason` is `edit` or `chat`. 200 the new state, 409, 422 |
| `GET /api/resumes/:id/versions`, `GET …/versions/:vid`, `POST …/versions/:vid/put-back` `{revision}` | as the profile's versions |
| `POST /api/resumes/:id/render` | make the PDF again from the stored content (after a failure) |
| the first five under `/api/sites/:id/` | E4 (read, view) and E5 (write) |
| `POST /api/sites/:id/again` | targeted only; queued with `build_from='profile'`, same address. 409 while it is being made, and when the posting is gone |

Every route looks the row up by `id` **and** `user_id`. A draft is at most 300 kB.

## How a draft becomes HTML

- The server answers with one HTML document, no scripts in it, everything escaped. The admin app puts it in `<iframe sandbox="allow-same-origin allow-scripts" srcdoc=…>` and works on its nodes from outside.
- **`allow-scripts` has to be there:** without it WebKit does not deliver events to listeners attached from the parent page (bugs.webkit.org 218086), so nothing could be edited in Safari. What keeps a draft from running anything is the first element of the document's head: `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src blob: data:">`. Tried on 2026-12-18 in headless Chromium: typing arrives, a `<script>` and an `onerror` in the document do not run.
- Clicks on links are stopped (`preventDefault`): a `mailto:` or `resume.pdf` would otherwise act inside the frame.
- `@page` margins do not exist in a browser: the resume's view gets the same margins as padding.
- Editable text: `<span data-edit="experience.0.bullets.2">`. Entries and sections: `data-item="experience.0"`, `data-item="awards"`. A company with its positions: `data-company="0 2"`. Places to add: `data-add="awards"`. Paths always use the **content's** own names and indexes, not the theme's.
- `contenteditable="plaintext-only"`; what comes back is `textContent`. Pasted formatting is never taken.
- Typing changes the draft at once and redraws nothing. Adding, moving, removing, undo, and leaving a formatted text (a date, a degree line) ask for a new view and put focus and scroll back.
- **Marks never reach a PDF or a public page.** The recorded output (`tests/unit/recorded_resumes/`, `src-generator/__tests__/themes/__recorded__/`) must not change by a byte.

---

## Stage E1: a resume has its own page; contents are stored (migration 014)

Leaves `main` with: Open on a resume shows it in the app, read-only; every resume and site made from now on keeps its content. Files: `models/resume.py`, `models/site.py`, new `models/output_version.py`, migration 014, new `services/content_rules.py`, `services/resume_generator.py`, `templates/resume/*.j2`, `worker.py`, `routers/resumes.py`, `schemas/resume.py`; UI: `App.tsx`, `pages/resumes.tsx`, new `pages/resume.tsx`, new `components/page-editor/frame.tsx`, `services/api.ts`, `types/resume.ts`.

- [x] Migration 014 and the models, with an up/down/up test beside `test_migration_profile_versions.py`, rows present.
- [x] `content_rules.py`, three functions, each for a resume or a site. `normalise(content)` never fails: numbers become text, a text where a list belongs becomes a list of one, what has no usable shape is dropped, unknown keys are kept out. For a site, "known" is every key `profile_transform` reads, not only the fields of `section_rules`: a position's `location` and a project's `url` are printed today and must not vanish from a public page. It is used where a model's answer is stored and where older content is read, for resumes and for sites. `shape(content)` is for a draft that is only shown (the `view` route): strict about types, but empty texts and entries stay, or the indexes in the marks would move. `check(content)` is for what a person saves: `shape`, then it trims, drops entries with nothing in them, refuses NUL and half characters (as `section_rules.clean_text`), more than 300 kB; problems are `{loc, msg}`. Dates are text: a resume prints them as written.
- [x] The worker stores a resume's content normalised, with `basics` and each position's group (`employers.with_groups_from` on the normalised positions, also when the profile has none, so that a group the model made up goes); it strips both before the trim prompt and puts them back after it; `revision` +1 and `pdf_revision` to the same. All of it in the transaction that says `ready`, so that what is stored is what the PDF shows. An answer with nothing usable in it fails, as one that is not JSON does.
- [x] The worker stores a site's `content` (after tailoring and `with_groups_from`, normalised, without `basics.photo`), `revision` +1, `content_saved_at` null, in the transaction that says `ready`. Nothing reads it yet. The build gets the normalised content too, so that stored and shown are the same. A tailored answer with nothing usable in it fails; it never publishes an empty page, nor one where a whole section the model wrote could not be read (`lost_sections`).
- [x] `stored_content(…)` gives the stored content, completed from the profile for an older row (`revision` 0). A `basics` found in such a row is the model's and is thrown away; so is one in a new answer, before the profile's is put in.
- [x] `render_resume_html(..., marks=False)`: one function given to the templates writes each value; with `marks` it wraps it in `data-edit` (`data-item` and `data-add` are E3's). `skills.items` and `projects.technologies`, joined with ", " today, get one mark per item with the same commas between. Dates get one mark each. Recorded files unchanged.
- [x] Routes `content` and `view`; `frame.tsx` showing the view; the page with title line, Download, page count.
- [x] **Prove the frame now, not in E2:** a throwaway page that types into a marked text, in Chromium and in WebKit (Playwright's container). Playwright's WebKit is newer than people's Safari, so also keep `allow-scripts` in a test.
- [x] Tests: `<script>`, `onerror` and `</style>` in every field come back escaped, and do not run in the frame; the view of every theme with marks, and the same content without marks equal to the recorded file; another person's id 404; an old row without `basics`, and one with a `basics` the model wrote; stored content with `"date": 2019` and a text for a list opens; a site whose profile has a position's `location` and a project's `url` still prints both; a site's `content` after a real build. One real PDF is made through the worker (today only the page breaks are tested with one).
- [x] Walk on the dev stack, then `make check`, review, pull request.

## Stage E2: typing in a resume, saving, the new PDF

Leaves `main` with: click a text, change it, Save, new PDF. Needs E1. Files: new `services/output_content.py`, `worker.py` (a new job only), `services/job_queue.py`, `routers/resumes.py`; new `components/page-editor/` (`draft.ts`, `save-bar.tsx`, more in `frame.tsx`), new `lib/draft-storage.ts`, `pages/resume.tsx`, `contexts/auth-context.tsx`.

- [x] `output_content.save_resume(...)`: lock the row `FOR UPDATE`, rules 4 and 5, the version and the change in one transaction. `keep_version` is for both tables; a site's save has other checks and states and is E5's. The profile is only read, never locked (`write_profile` locks it before the resumes). "Equal" compares both sides trimmed (`content_rules.tidied`): what is stored was not trimmed, what a person saves is.
- [x] New worker job `render_resume_job(resume_id)`: no AI. One lock per resume (as `_site_locks`). Reads content and revision, renders without holding a lock, writes the PDF to a temporary file beside the old one; then, in one short transaction with the row locked, replaces the old file and sets `actual_pages`, `pdf_revision` and `render_error = null`, or does nothing when `pdf_revision` is already as high (two processes must not leave the older file under the newer number). General or targeted is read from `file_path`; `job_posting_id` is emptied with its posting. Ends like `generate_resume_job` with `_settle_resume` (its `pdf_path` set): that publishes a general one, and removes the file when the resume was deleted meanwhile. A failure writes `render_error` only, and only while the row is still at the revision that failed. Own limit 120 s.
- [x] **`status` stays `ready` the whole time.** Do not reuse `queued`: `newest_general_resume` asks for `ready`, so a portfolio built in that moment would lose its resume link; and `fail_overdue` counts a resume from `created_at`, so an older one would be ended as failed at once.
- [x] **Do not queue it with `enqueue_job` as it is:** when Redis is away that helper sets the row to `failed`. Give it a way to write only `render_error` ("The new PDF could not be started…") and leave the status.
- [x] No dead end: Save and `POST …/render` clear `render_error` and set `render_asked_at`. A Save with content equal to what is stored writes nothing, but queues a render when `pdf_revision < revision`. "Updating" is `pdf_revision < revision` without `render_error`; 10 minutes after `render_asked_at` the API answers "The new PDF was not made" instead. With that sentence there is a button **Make the PDF again**. The list says when a PDF does not show the last changes (`pdf_behind`), so that an old one is not sent by mistake.
- [x] `draft.ts`, pure: the draft, the revision it began from, undo and redo steps; `setText(path)` and `setSections(sections)` (the chat needs the second). Knows nothing about resumes: the shape comes in as a description (`resume-shape.ts`). The drafts live above the pages (`contexts/drafts-context.tsx`), since Log out and the browser's warning need them on every page. A save that got no answer is kept and sent again first, as the Profile forms do; otherwise the next save would meet it as somebody else's change.
- [x] `frame.tsx`: makes `[data-edit]` editable, turns input into `setText`, focuses by path. The document is loaded once; a later view is put into it in place, at once with focus and caret, so that no key is lost. A view is shown only when the draft is still the one it was asked for, and never under a cursor that is typing (it could regroup employers, or take an emptied text away): then it waits until the cursor leaves. While the page shown has another structure than the draft, nothing can be typed into it. Where the template writes something for an empty text ("Present", "Name"), the cursor finds the stored text.
- [x] The button says **Save and publish** by `public` in the content's answer (the PDF stands at the portfolio's address, linked or not), which is wider than `on_portfolio`.
- [x] `draft-storage.ts`: `sessionStorage` under `vitae.draft.<personId>.<resume|site>.<id>`. The same rules as `profile-forms-storage.ts`: another person's are removed, never shown; Log out clears this tab's, after the existing question about unsaved changes. A stored draft that does not fit the shape is dropped. `beforeunload` while there is an unsaved draft (skip when `isLeaving()`).
- [x] The heading over several positions at one company is marked with one position's `company`. Typing in it changes every position under it whose name is the heading's (`employers.shows_own_company` says which are not), or the others would print the old name under the new heading. The server names them in the mark (`data-with`).
- [x] 409: "This resume was changed somewhere else since you opened it. Your changes are still here, not saved." Two buttons: **Load the stored one** (the draft goes) and **Save mine instead** (sends the new revision; the stored one is kept as a version).
- [x] Too long: a sentence when `actual_pages > page_target`.
- [x] Tests: `draft.ts`; the frame in jsdom (input, paste with formatting, locked); API: 409, the same save twice, version kept once, Redis away, render failure keeps the old PDF and its link and the button gets a new one, save while the PDF is being made (the PDF ends at the newest revision), deleted while rendered leaves no file, a general resume's public copy is replaced.
- [x] Walk in Chromium and WebKit. `make check`, review, pull request.

## Stage E3: adding, moving, removing; earlier versions of a resume

Leaves `main` with: the whole editor for resumes. Needs E2. Files: `components/page-editor/` (`toolbar.tsx`, `draft.ts`, new `experience-rules.ts`, `versions.tsx`), `frame.tsx`, `hooks/use-resume-editor.ts`, `hooks/use-draft-view.ts`, `templates/resume/*.j2`, `services/resume_generator.py` (the view), `services/output_content.py`, `routers/resumes.py`, `pages/resume.tsx`.

- [x] Add, move and remove in `draft.ts`, each one undo step that says where the cursor goes. The buttons stand in a strip above the page that stays in view (a row over the text would cover the line above the one being typed); the place a button is about is outlined in the page. By keyboard too: Enter makes the next line, Backspace removes an empty one, Alt+Up and Alt+Down move, Alt+F10 leads to the strip.
- [x] **What can be moved.** Lines, entries, and in experience a whole company: companies stand in the order of the list, the positions inside one are sorted by date, so moving one of those would show nothing. Sections are added (at their place in the page, `data-add`) and removed, not moved.
- [x] **An empty text has a place** (the view only): a field that is there and empty prints an empty mark, shown by its name in grey; a missing one prints nothing and is offered under "Add". So a field that was emptied and saved can be had again. What is still empty at Save goes.
- [x] **No key is lost while the new view is on its way.** The indexes of the page shown do not fit the draft then, so what is typed goes into the draft at the new place, and the cursor goes there when the view is in. A view is taken when its structure is the draft's, even if a text differs by then. The page shown is not touched while waiting; a press on another text moves the target there (`placeOf`). Fast typing and input methods are tried in a real browser.
- [x] **Grouping after an edit.** `with_groups_from` writes an id on every position that matches one of the profile's, and a position with one is grouped by it alone. A position added at a company copies it. A heading over several positions renamed: they stay together (a common id is written when none has one, or a placeholder name like "Confidential" would split them). One position renamed: it takes the id of a company that has that name already; otherwise it keeps an id it shares with others and loses one it has alone.
- [x] An end date that is typed clears `current` (a site's content), and clearing the end date does not set it. The function is shared (`experience-rules.ts`); a resume has no such field.
- [x] Versions: list, look (the `view` route with that version's content), put back with its revision. Not `ProfileDiffView`: a resume's sections have other fields. The 21st drops the oldest. Put back is off while the page has unsaved changes.
- [x] Tests for each; walk; `make check`, review, pull request.

## Stage E4: a site has its own page

Leaves `main` with: Open on a site shows it in the app, read-only; Make again. Needs E1, E2 (`output_content.py` keeps the versions), and D1 merged first (both change `worker.py`); no migration. Files: `worker.py`, `services/output_content.py`, `src-generator/` (new `edit-view/`, `app/lib/mark.ts`, primitives and themes), `src-api/Dockerfile`, `config.py`, `services/profile_transform.py`, new `services/site_view.py` and `services/site_printed.py`, `routers/sites.py`; UI `App.tsx`, `pages/sites.tsx`, new `pages/site.tsx`.

- [x] **The view renderer.** The themes are server components without hooks or scripts, so `renderToStaticMarkup` gives the page without `next build`. `edit-view/build.mjs` makes `edit-view/dist/render.mjs` (Vite: all ten theme pages, chosen as `app/page.tsx` does) and `site.css` (PostCSS: Tailwind plus the themes' `theme.css`). The API runs `node render.mjs` with the draft on stdin, 10 s limit, at most three at once, and gets the whole HTML document. The renderer's errors name the kind and the place only: a message could quote the person's text.
- [x] **No `vh` in `site.css`.** The app's frame is as high as its page, and the themes say `min-h-screen`: each would push the other without end. The build writes 1vh as 8 px.
- [x] Who builds it: the Dockerfile in the image; `npm run build:view` on a machine, called by `make check` before the API's tests. `dist/` stays out of git; a setting names its path. `vite` becomes a direct dependency (it is there only through `vitest` today). Keep `edit-view/` out of the type-check of `next build` (`exclude` in `tsconfig.json`): an error there must not stop live sites from being built; `make check` type-checks it by itself.
- [x] Fonts: `next/font/google` does not run outside Next. The view's document takes the same families from Google's stylesheet and sets `--font-heading` and `--font-body`. A test compares the families with `themes/*/fonts.ts`.
- [x] **The paths come with the data.** `profile_transform` gets `paths=True` for the view and then gives each object a `marks`: its place in the stored list (before entries that are not objects are filtered out) and the content's name of each field that is there (`responsibilities` is `highlights`, `fieldOfStudy` is `field`). So `mark(cert, 'name')` in a theme knows its path, and an empty field is told from a missing one. Which position carries a company's heading, and which share it, is decided in `employers.py` for resumes and sites alike.
- [x] `mark.ts`: gives the text alone unless the renderer has switched marks on for its process; never in `next build`. No React context: the pages are server components. In the primitives and in the heroes and headers of the themes. Recorded markup unchanged.
- [x] **All the marks of E3 too** (`data-item`, `data-company`, `data-with`, `data-add`, an empty mark for a field that is there and empty), so that E5 needs nothing more from the generator. A path stands once in a page: the name is marked in the heading, not in the navigation and the copyright line.
- [x] A table in one place, `services/site_printed.py`: which sections and fields each theme prints on which kind of page. A test draws the pages and keeps it true. C2 needs it for its prompt.
- [x] The photo in the view: the sign-in does not reach an `<img>` in a frame. The admin app replaces its address with the `blob:` URL of `hooks/use-profile-photo.ts`. It is today's photo, as the next build would take it.
- [x] What can be opened: a site with content that is not being made. One whose regeneration failed shows the old text, which is still public. One without content says why (made before contents were kept, or never made).
- [x] `POST /api/sites/:id/again` (targeted), with its button and question; the sentence for sites without content. Before a new build replaces content, the old one goes into `output_versions` with reason `again`, in the same transaction as the new content, as soon as the pages are public (the stored text is then the one visitors see, also when the job fails after that or the site was asked for again meanwhile): when the person had saved changes (`content_saved_at`), and when a model wrote it (a tailored site), since it cannot be had again. Not for a portfolio nobody edited: that is the profile, which has its own versions, and it would push the person's edits out of the 20.
- [x] Tests: all ten pages in the view with marks, and without marks equal to the recorded markup; a real build writes no `data-edit` in any file; `make check-image` (the renderer is in the image and runs with no network).
- [x] `make check`, `make check-image`, walk, review, pull request.

## Stage E5: editing a site on its page

Leaves `main` with: the same editor for sites, Save and publish, earlier versions. Needs E3 and E4; no migration. Files: `worker.py`, `routers/sites.py`, `services/site_service.py`, `services/output_content.py`, `services/content_rules.py`; UI `pages/site.tsx`, `pages/sites.tsx`, `hooks/use-page-editor.ts` (the resume's hook, opened up), `page-editor/site-shape.ts`, `save-bar.tsx`, `versions.tsx`.

- [x] `build_from == 'content'` in the worker: no profile data, no model; the photo, `has_resume`, the posting's title and company are read as today. Such a build leaves `generated_at` alone (it is the date of the profile in the site, and the portfolio's "out of date" mark is worked out from it), leaves `tailored`, `revision`, `content_saved_at` and `content` alone. A deleted posting does not stop it; the site then shows no posting line.
- [x] Generate, Regenerate and Make again set `build_from='profile'`; Retry leaves it, so a failed publish of an edit is retried as that. One exception: a targeted site whose posting is gone and that has a text is retried from its text, since the build from the profile cannot be done.
- [x] An image from before 014 (after a way back) builds a site without touching `content`: it then differs from the public page. Nothing shows it but the dates; if that way back was ever taken, make such a site again before it is edited. (Nothing to build.)
- [x] **Save checks with `section_rules.prepare`, and puts the text together from the draft** (`content_rules.check_site`), section by section against the stored, normalised content. Not with `compose`: it does not know a position's `location` and a project's `url`, and would drop them from the public page when an entry is added or removed in the same save. Only what the person changed is checked; a stored text that breaks the rules blocks nothing. Problems name the draft's own indexes, empty entries counted.
- [x] Save sets `build_from='content'`, `status='queued'` and the content in one transaction, then `enqueue_job` (here its `failed` is right: Retry publishes). While an edit is being published the site can be opened and typed in, and Save waits (409, the bar says so). While it is made from the profile it cannot be opened, as in E4.
- [x] **A failed site can be saved, whatever its last try was.** (This plan first had a 409 for a Regenerate or Make again that did not finish. That is a dead end when the posting is gone, and when the model has no credit.) What is published then is the stored text with the edit, in the theme the row names, which is the one the page in the app shows.
- [x] **A saved text is never overtaken:** a build from the profile that ends after a text was saved (the API had given it up as lost) does not store its own over it.
- [x] Formatted texts: a date range has two marks, a degree line two (`degree`, `field`), an award's line two. On focus the text becomes what is stored; on leaving, a new view.
- [x] **What the page does not print is kept and not offered.** The content's answer carries `printed` (from `services/site_printed.py`), and the shape is made from it.
- [x] Regenerate asks first when `content_saved_at` is set, on the site's page and in the dialog on Sites; Make again asks always. Their texts say that the old text is kept under Earlier versions. With changes not saved, both wait until these are saved or discarded.
- [x] What is printed and has no mark cannot be edited on the page: the LinkedIn address (the page says "LinkedIn"), a publication's address, a position's location, a project's address. A line under the page says so.
- [x] The hint for the portfolio: "Changes here are on this site only. Your profile stays as it is." (SETTLED 2.)
- [x] Tests: save, build, visit: the text is on the public page and the address is the same; a profile change after it marks the portfolio out of date and leaves the text; two tabs; a section the rules refuse; Retry after a failed publish; a not tailored site stays marked so.
- [x] Walk with all five themes, Chromium and WebKit. `make check`, review, pull request.

Each stage brings `CLAUDE.md` up to date (endpoints, tables, "What is public"). E5 adds a line to the spec of 2026-03-31 where it calls targeted sites immutable.

## Testing without anybody's key

None of the five stages makes a new AI call. Where a resume has to exist first, use the stand-ins of `tests/integration/test_public_files.py` in tests and the local model in the walk: see "Seeing a real model's answer" in the [building order](2026-12-18-build-order.md).

## Left out on purpose

Changing fonts, colours or the order of sections; changing the theme of something already made (now possible without an AI call, a small later addition); adding a field the theme does not print; editing by two people at once; Make again for resumes (delete and make a new one, as today).
