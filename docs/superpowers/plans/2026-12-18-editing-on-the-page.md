# Editing a Resume or Site on Its Page — Implementation Plan

**Goal:** The person opens a finished resume or site in the admin app, sees it as it looks, clicks a text, changes it, and saves. The PDF or the public page then shows the change. No AI call is made.

**Architecture:** Every resume and every site gets its own stored content with a revision number and earlier versions. The admin app holds one draft in the browser; the server turns a draft into marked HTML, and only Save writes. A saved resume is rendered to PDF again; a saved site is built again from its own content.

**Read first:** `CLAUDE.md`, then the code named in each stage. Written against `main` at 1ce236a. Re-read against the code before building; line numbers drift.

**Related plans:** [building order](2026-12-18-build-order.md), [refining by chat](2026-12-18-refining-by-chat.md), [choosing documents](2026-12-18-choosing-documents.md). Where they meet, **this plan holds the rules** (see "The rules all three plans follow"); the others point here.

An **ANSWER** mark shows where a decision that is still open lands, and what changes with it. The plan is written for the recommended answer.

---

## What the app does today

- **A resume** is a row with `tailored_content` (JSON written by the model: `summary`, `experience[{company,title,start_date,end_date,bullets}]`, `skills`, `education`, `certifications`, `projects`, `publications`, `awards`, `languages`; no `volunteer`) and a PDF at `resumes/<user>/[general/]<id>.pdf`. The name and contact lines are **not** in the row: the worker takes them from the profile as it renders (`worker._generate_resume`), and takes the hand-made grouping of employers from `profile.data["experience"]`. Nothing ever renders a stored resume again.
- **A site** is a row with no content at all, and a folder of static files. A targeted site's tailored profile exists only in the worker's memory and is gone after the build. A portfolio is the profile as it was at `generated_at`.
- There is no page for one resume or one site: two lists with dialogs (`pages/resumes.tsx`, `pages/sites.tsx`). Resumes: Download, Delete. Sites: Visit, Retry (failed only), Delete (targeted only), Regenerate (portfolio).
- `docs/superpowers/specs/2026-03-31-phase3a-sites-generator-wiring-design.md` says targeted sites are immutable once made, so that a shared link never changes. This plan changes that: see ANSWER 3.

## What the person sees and does

1. On Resumes or Sites, each finished row has **Open**. It leads to `/app/resumes/:id` or `/app/sites/:id`.
2. The page shows the resume or site as it looks, in its own theme. A line above says what it is, when it was made, and for a resume how many pages the PDF has.
3. Moving over a text shows a thin outline; clicking puts the cursor in it. Enter in a bullet starts the next bullet. Escape undoes the current text.
4. A bullet, a skill, an entry or a whole section shows small buttons when it has the focus: add below, move up, move down, remove. A section that is empty has an **Add** button at its place. Every change can be undone and redone.
5. A date is edited as it was typed (`2015-03`), and is shown formatted again when the cursor leaves it.
6. A bar at the foot says "Not saved yet" with **Save** and **Discard**. For a site the button says **Save and publish**. Leaving the page, a reload and an expired sign-in keep the draft in this tab.
7. After Save a resume says "Updating the PDF…", then the new page count. If it is longer than was asked for, the page says so ("3 pages; you asked for 2") and shortens nothing by itself.
8. A site says "Publishing…" until the new build is there. Until then visitors see the old page.
9. **Earlier versions** lists what the content was before each save, newest first, at most 20, each with a look and **Put back**.
10. Changing the profile later does not touch the text: the resume says "Made before your last profile change" as today. **Regenerate** on a portfolio, and **Make again** on a targeted site, replace the person's own changes; when there are any, the dialog says so first, and the old content is kept as an earlier version.

What cannot be edited on the page: what the theme writes itself (section titles, "Obtained:", the copyright line), the photo, the line naming the job posting, and fields the theme does not print (for example awards on a targeted site). The page does not show them, so there is nothing to click.

**ANSWER 1 (Joe: "on the page").** Written for clicking in the page itself. If he means a form beside the page, stages E1 and E3 stay as they are without the marks; E2 and E4 become one stage that puts a form (the pattern of `components/profile/entry-form.tsx`) next to the same view.

**ANSWER 2 (Joe: the portfolio).** Written for "an edit on the portfolio changes the portfolio only". If he wants it to change the profile: E4's Save for `type == "portfolio"` sends the changed sections to `PUT /api/profile/sections/:section` and then regenerates; nothing is stored in `sites.content` for portfolios. The rest is unchanged.

**ANSWER 3 (hub: a shared address).** Written for "an edited targeted site keeps its address; visitors see the new text after Save and publish". If the old rule is kept, Save on a targeted site makes a new site row with a new slug and leaves the first; E4 only.

## The rules all three plans follow

1. **Own content.** What a resume or site shows is its own content. Editing it never changes the profile, and a profile change never changes it.
2. **One draft.** The editor and the chat change the same draft, in the browser. Nothing is stored and nothing is published until Save.
3. **One writer at a time in the page.** While the chat answers, the page cannot be edited (Stop ends the wait). So an answer is always about the draft it was asked of.
4. **Save names its revision.** `PUT …/content` carries the `revision` the page opened with. Another revision is stored by now: 409, nothing written, the draft stays. The stored content already equals the draft: success, nothing written (so a save whose answer was lost can be sent again).
5. **A version before every replacement.** Save, Put back, Regenerate and Make again store the content they replace, in the same transaction. Newest 20 for each resume or site. These versions have nothing to do with the profile's versions.
6. **Never sent to a model, never printed:** `employer_group`. `employers.strip_groups` before a prompt, `with_groups_from` after it, as today.
7. **No rewriting behind the person's back.** A save makes no AI call; a resume that has become too long is not trimmed.

## Data

Migration **014** (stage E1, both tables, so that E3 needs none). Every new column is nullable or has a default; no row is rewritten.

| Table | Column | Meaning |
|---|---|---|
| `resumes` | `revision` int, default 0 | +1 with every stored change of the content |
| `resumes` | `pdf_revision` int, default 0 | the revision the PDF on disk shows |
| `resumes` | `content_saved_at` timestamptz, null | the last save by the person; null: none |
| `resumes` | `render_error` text, null | why the last new PDF failed, a sentence |
| `sites` | `content` jsonb, null | what the site was built from: the shape of a profile, after tailoring, with `employer_group`, without `basics.photo` |
| `sites` | `revision` int, default 0; `content_saved_at` timestamptz, null | as above |
| `sites` | `build_from` varchar(10), default `'profile'` | `'content'`: the next build uses `content` and makes no AI call |
| new `output_versions` | `id`, `user_id` (cascade), `resume_id` null (cascade), `site_id` null (cascade), `content` jsonb, `revision` int, `reason` text, `created_at` | a check constraint: exactly one of the two ids. Index on each id with `created_at`. Reasons: `edit`, `chat`, `put_back`, `again` |

The resume's own content stays in `resumes.tailored_content`. From E1 on the worker also puts `basics` (name, title, email, phone, location, linkedin, website) and each position's `employer_group` into it. No column is needed for that.

**Downgrade 014** drops the table and the columns: own changes to sites are lost; resumes keep their last text. The older image runs with 014 applied (it reads none of it).

### Resumes and sites already made

- **Resume with `tailored_content`:** can be opened and edited. `basics` and the grouping are taken from the profile as it is now and stored with the first save.
- **Resume without it** (failed): Open is not offered.
- **Site without `content`** (everything made before E3): Open shows one sentence and one button, since the text cannot be had back from the database. Portfolio: "Regenerate it once to be able to edit it." Targeted: "Make it again to be able to edit it. Its text will be written anew." Its public page stays as it is until then.
- Nothing is regenerated by the migration or by the deploy.

## Model calls and cost

None for viewing, editing, saving, Put back or rendering. **Make again** on a targeted site costs what making it cost: one tailoring call, two if the first answer is not JSON.

## API

| Call | What it does |
|---|---|
| `GET /api/resumes/:id/content` | `{content, revision, pdf_revision, render_error, pages, page_target}`; 409 while it is being made, 404 when there is no content |
| `POST /api/resumes/:id/view` `{content}` | `{html}`: the draft as HTML with marks. Stores nothing. 422 with `{loc,msg}` for a content of the wrong shape |
| `PUT /api/resumes/:id/content` `{revision, content, reason}` | Save; `reason` is `edit` or `chat`. 200 the new state, 409, 422 |
| `GET /api/resumes/:id/versions`, `GET …/versions/:vid`, `POST …/versions/:vid/put-back` `{revision}` | as the profile's versions |
| the same five under `/api/sites/:id/` | E3 (read, view) and E4 (write) |
| `POST /api/sites/:id/again` | targeted only; queued with `build_from='profile'`, same address. 409 while it is being made, and when the posting is gone |

Every route looks the row up by `id` **and** `user_id`. A draft is at most 300 kB.

## How a draft becomes HTML

- The server answers with one HTML document, no scripts in it. The page puts it in `<iframe sandbox="allow-same-origin" srcdoc=…>`: without `allow-scripts` nothing in a draft can run, and the admin app can still reach the nodes to make them editable.
- Editable text: `<span data-edit="experience.0.bullets.2">`. Things that can be moved or removed: `data-item="experience.0"`. Places to add: `data-add="awards"`. Paths always use the **content's** own names and indexes, not the theme's.
- `contenteditable="plaintext-only"`; what comes back is `textContent`. Pasted formatting is never taken.
- Typing changes the draft at once and redraws nothing. Adding, moving, removing, undo, and leaving a formatted text (a date, a degree line) ask for a new view and put focus and scroll back.
- **Marks never reach a PDF or a public page.** The recorded output (`tests/unit/recorded_resumes/`, `src-generator/__tests__/themes/__recorded__/`) must not change by a byte.

---

## Stage E1: a resume has its own page and content (migration 014)

Leaves `main` with: Open on a resume shows it in the app, read-only. Files: `models/resume.py`, `models/site.py`, new `models/output_version.py`, migration 014, new `services/content_rules.py`, new `services/output_content.py`, `services/resume_generator.py`, `templates/resume/*.j2`, `worker.py`, `routers/resumes.py`, `schemas/resume.py`; UI: `App.tsx`, `pages/resumes.tsx`, new `pages/resume.tsx`, `services/api.ts`, `types/resume.ts`.

- [ ] Migration 014 and the models, with an up/down/up test beside `test_migration_profile_versions.py`, rows present.
- [ ] `content_rules.py`: pydantic models of the resume's shape (the JSON in `GENERAL_SYSTEM_PROMPT` plus `basics` and `employer_group`). `clean(content)` trims, drops entries with nothing in them, keeps unknown keys out, refuses NUL and half characters (reuse `section_rules.clean_text`), refuses over 300 kB. Dates are text: a resume prints them as written. Problems are `{loc, msg}`.
- [ ] The worker stores `basics` and the groups in `tailored_content` when it makes a resume (`employers.with_groups_from` first), strips both before the trim prompt and puts them back after it, sets `revision` +1 and `pdf_revision` to the same.
- [ ] `output_content.py`: `resume_content(db, resume)` gives the stored content, completed from the profile for an older row. `save(...)`, `list_versions`, `put_back` for both tables: lock the row `FOR UPDATE`, rules 4 and 5, one transaction. Lock order where both are needed: profile, then resume (as in `write_profile`).
- [ ] `render_resume_html(..., marks=False)`: a Jinja macro writes each value; with `marks` it wraps it as described. `skills.items` and `projects.technologies`, joined with ", " today, get one mark per item with the same commas between. Dates get one mark each. Recorded files unchanged.
- [ ] New worker job `render_resume_job(resume_id)`: no AI. One lock per resume (as `_site_locks`). Reads content and revision, renders, writes the PDF to a temporary file beside the old one and `os.replace`s it, sets `actual_pages`, `pdf_revision` and `render_error = null` in one UPDATE that does nothing when `pdf_revision` is already higher; then `_settle_resume`'s publishing for a general one. A failure writes `render_error` only. Own limit 120 s.
- [ ] **`status` stays `ready` the whole time.** Do not reuse `queued`: `newest_general_resume` asks for `ready`, so a portfolio built in that moment would lose its resume link; and `fail_overdue` counts a resume from `created_at`, so an older one would be ended as failed at once. "Updating" is `pdf_revision < revision` with no `render_error`; after 10 minutes from `content_saved_at` the API answers with "The new PDF was not made. Save again." instead.
- [ ] Routes `content` and `view`. The page: view in the frame, title line, Download, page count.
- [ ] Tests: a draft with `<script>`, `</style>` and quotes in every field comes back escaped; view of every theme with marks, and the same content without marks equal to the recorded file; another person's id 404; an old row without `basics`. One real PDF is rendered (there is no such test today).
- [ ] Walk on the dev stack, then `make check`, review, pull request.

## Stage E2: editing a resume on its page

Leaves `main` with: click, change, Save, new PDF, earlier versions. Needs E1. Files: new `src-ui/src/components/page-editor/` (`draft.ts`, `frame.tsx`, `toolbar.tsx`, `save-bar.tsx`), new `lib/draft-storage.ts`, `pages/resume.tsx`, `contexts/auth-context.tsx`, `routers/resumes.py`.

- [ ] `draft.ts`, pure: the draft, the revision it began from, undo and redo steps; `setText(path)`, `add`, `move`, `remove`; a step may be one text or a whole set of sections (the chat needs the second). Knows nothing about resumes: the shape comes in as a description (which lists hold text, which hold entries, what a new entry looks like).
- [ ] `frame.tsx`: puts the view in, makes `[data-edit]` editable, turns input into `setText`, focuses by path, restores scroll. Props `{html, draft, locked, onChange, onNeedView}`.
- [ ] `draft-storage.ts`: `sessionStorage` under `vitae.draft.<personId>.<resume|site>.<id>`. The same rules as `profile-forms-storage.ts`: another person's are removed, never shown; Log out clears this tab's, after the existing question about unsaved changes. A stored draft that does not fit the shape is dropped.
- [ ] `beforeunload` while there is an unsaved draft (skip when `isLeaving()`).
- [ ] `PUT content`, then queue `render_resume_job`. Follow it with the list's polling (3 s) while `pdf_revision < revision`.
- [ ] 409: "This resume was changed somewhere else since you opened it. Your changes are still here, not saved." Two buttons: **Load the stored one** (the draft goes) and **Save mine instead** (sends the new revision; the stored one is kept as a version).
- [ ] Earlier versions with a look (the `view` route with that version's content) and Put back. Not `ProfileDiffView`: a resume's sections have other fields.
- [ ] Too long: a sentence when `actual_pages > page_target`.
- [ ] Tests: `draft.ts` in vitest; the frame in jsdom (input, paste with formatting, locked); API: 409, the same save twice, version kept once, 21st version drops the oldest, save while the PDF is being made (two jobs, the PDF ends at the newest revision), a general resume's public copy is replaced, render failure keeps the old PDF and its link.
- [ ] Walk: Chromium headless, and WebKit in Playwright's container for `plaintext-only` and the sandboxed frame. `make check`, review, pull request.

## Stage E3: a site has its own page and content

Leaves `main` with: Open on a site shows it in the app, read-only; Make again. Needs E1; no migration. Files: `worker.py`, `services/site_service.py`, `services/profile_transform.py`, `services/site_generator.py`, `routers/sites.py`, `src-api/Dockerfile`, `src-generator/` (new `edit-view/`, `app/lib/mark.ts`, primitives and themes), UI `pages/sites.tsx`, new `pages/site.tsx`.

- [ ] The worker stores `content` (after tailoring and `with_groups_from`), `revision` +1 and `generated_at = read_at` when it finishes a build from the profile. `basics.photo` is left out. When `content` was there and `content_saved_at` is set, the old one goes into `output_versions` with reason `again`, and `content_saved_at` becomes null.
- [ ] `build_from == 'content'`: no profile data, no model; the photo, `has_resume`, the posting's title and company are read as today. `generated_at` is **not** moved: it is the date of the profile in the site, and the portfolio's "out of date" mark is worked out from it. A deleted posting does not stop such a build; a site then shows no posting line. Generate, Regenerate and Make again set `build_from='profile'`; Retry leaves it as it is, so a failed publish of an edit is retried as that.
- [ ] **The view renderer.** The themes are server components without hooks or scripts, so `renderToStaticMarkup` gives the page without `next build`. Tried on joeco on 2026-12-18 with the repository's own Vite: bundle 0.5 s, two pages 13 ms, Tailwind's CSS 1 s. `edit-view/build.mjs` makes, during the image build, `edit-view/dist/render.mjs` (all ten theme pages behind the switch of `app/page.tsx`) and `site.css` (Tailwind plus the themes' `theme.css`). The API runs `node render.mjs` with the draft on stdin, 10 s limit, and gets the HTML.
- [ ] Fonts: `next/font/google` does not run outside Next. The view's document takes the same families from Google's stylesheet and sets `--font-heading` and `--font-body`. A test compares the families with `themes/*/fonts.ts`.
- [ ] `mark.ts`: `mark(path, text)` returns the text alone unless the renderer has switched marks on for its process; never in `next build`. No React context: the pages are server components. Put it in the primitives (about 13) and in the heroes, headers and footers of the themes (about 10 places). Recorded markup unchanged.
- [ ] Paths: `profile_transform` gets `paths=True` for the view, and then gives every position of `workExperienceGroups` its index in the content (the indexes are known in `employers.group_indexes` and dropped today), and each field its name in the content (`responsibilities` is `highlights`, `fieldOfStudy` is `field`). Index the stored list, before entries that are not objects are filtered out.
- [ ] The photo in the view: the sign-in does not reach an `<img>` in a frame. The page replaces its address with the `blob:` URL of `hooks/use-profile-photo.ts`.
- [ ] `POST /api/sites/:id/again`, with the button and its question. The Sites list's Open, and the sentence for sites without content.
- [ ] Tests: all ten pages in the view with marks, and without marks equal to the recorded markup; a real build from `content` beside `test_generated_site_files.py`, and no `data-edit` in any file it wrote; Retry after a failed publish; `make check-image` (the Dockerfile changes: the renderer must be in the image and run with no network).
- [ ] `make check`, `make check-image`, walk, review, pull request.

## Stage E4: editing a site on its page

Leaves `main` with: the same editor for sites, Save and publish, earlier versions. Needs E2 and E3. Files: `pages/site.tsx`, `routers/sites.py`, `page-editor/` (a description of the site's shape), `lib/draft-storage.ts` unchanged.

- [ ] The site's content has the profile's ten sections, so Save checks with `section_rules.prepare`/`compose` against the stored content, section by section, as `accept_proposal` does. Its sentences are shown beside the text (`loc` becomes a path).
- [ ] Save sets `build_from='content'`, `status='queued'` and the content in one transaction, then `enqueue_job`. 409 while the site is queued or being built: the draft waits and the bar says so.
- [ ] Formatted texts: a date range has two marks, a degree line two (`degree`, `field`), an award's line two. On focus the text becomes what is stored; on leaving, a new view.
- [ ] Regenerate and Make again ask first when `content_saved_at` is set.
- [ ] The hint for the portfolio: "Changes here are on this site only. Your profile stays as it is." (ANSWER 2.)
- [ ] Tests: save, build, visit: the text is on the public page and the address is the same; a profile change after it marks the portfolio out of date and leaves the text; two tabs; a section the rules refuse.
- [ ] Walk with all five themes, Chromium and WebKit. `make check`, review, pull request. Update `CLAUDE.md` (endpoints, tables, "What is public") in each stage.

## Testing without anybody's key

None of the four stages makes a new AI call. Where a resume has to exist first, use the stand-ins of `tests/integration/test_public_files.py` in tests and the local model in the walk: see "Seeing a real model's answer" in the [building order](2026-12-18-build-order.md).

## Left out on purpose

Changing fonts, colours or the order of sections; changing the theme of something already made (now possible without an AI call, a small later addition); adding a field the theme does not print; editing by two people at once; Make again for resumes (delete and make a new one, as today).
