# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

This is a **containerized web application** for generating professional portfolio websites and targeted resumes from a user's document repository. Built with **Python** (FastAPI backend) + **React** (admin UI) + **Next.js** (site generation) + **PostgreSQL**, deployed via Docker Compose.

**Architecture**: 5 services in production — PostgreSQL, Python API, Admin App (Nginx + React), Next.js Generator, Public Sites (Nginx static).

## Product Model

Users build a **document repository** over time — uploading resumes, project descriptions, accomplishment summaries, certifications, and other professional documents. AI synthesizes a unified professional profile from this corpus and produces three output types:

1. **Portfolio site** — a long-lived public presence generated from the full document repository
2. **Targeted site** — generated for a specific job posting, shareable via URL (e.g. `resume.joe.com/abc123`)
3. **Targeted resume PDF** — generated for a specific job posting, downloadable for applications

The document repository is the core asset. Sites and resumes are views into it.

### Two Separate Surfaces

- **Public sites** — static HTML served by Nginx. No login, no admin links, no CMS hints. Just clean portfolio content.
- **Admin app** — React SPA for document management, profile editing, and site generation. Separate subdomain.

## Architecture

```
Admin App (Nginx + React)  →  API (Python/FastAPI)  →  PostgreSQL
   app.domain.com                      │
                                       │ spawns
                                       ▼
                             Generator (Next.js)
                                       │
                                       ▼
                             Static output files
                                       │
Public Sites (Nginx)  ←── serves ────┘
   domain.com
```

## Monorepo Structure

```
/vitae/
├── src-api/          # Python REST API (FastAPI + SQLAlchemy + Alembic)
│   ├── app/
│   │   ├── main.py           # FastAPI app, middleware, startup lifespan
│   │   ├── config.py         # Settings via pydantic-settings
│   │   ├── database.py       # SQLAlchemy async engine + session factory
│   │   ├── models/           # SQLAlchemy ORM models
│   │   ├── routers/          # Endpoint groups (one file per resource)
│   │   ├── services/         # Business logic (testable without HTTP)
│   │   ├── middleware/       # Auth middleware
│   │   └── schemas/          # Pydantic request/response models
│   ├── migrations/           # Alembic migrations
│   ├── tests/
│   │   ├── unit/             # Fast, no external dependencies
│   │   └── integration/      # Uses testcontainers (real PostgreSQL)
│   ├── Dockerfile
│   ├── pyproject.toml
│   └── uv.lock
├── src-ui/           # React admin frontend (Vite + TypeScript)
├── src-generator/    # Next.js site/theme generator
├── docs/superpowers/ # Design specs and implementation plans
│   ├── specs/        # Approved specs
│   └── plans/        # Implementation plans (plan phase output)
└── docker-compose.yml
```

## Tech Stack

- **API**: Python 3.13, FastAPI, Uvicorn, SQLAlchemy 2.0 (async), Alembic, Pydantic v2, Pillow (image processing), httpx (async HTTP client)
- **Package management**: `uv` with committed `uv.lock`
- **Auth**: JWT (`python-jose`) + bcrypt
- **Database**: PostgreSQL 16 with `asyncpg`
- **Frontend**: React 18 + TypeScript + Vite + Tailwind CSS + shadcn/ui (Radix) + TanStack Query
- **Generator**: Next.js 14
- **LLM Gateway**: LiteLLM (unified interface for Anthropic, OpenAI, Gemini, OpenRouter, Ollama)
- **Containers**: Docker Compose with profiles (`dev`)

## Common Commands

```bash
# Docker (recommended for full-stack dev)
docker compose --profile dev up --build    # Start dev environment
docker compose --profile dev down          # Stop

# API — local development
cd src-api
uv run uvicorn app.main:app --reload      # Run API (port 8000)
uv run pytest tests/unit/ -v              # Unit tests (fast, no Docker needed)
uv run pytest tests/integration/ -v       # Integration tests (needs Docker for PostgreSQL)
uv run alembic upgrade head               # Run migrations

# Worker — local development
cd src-api
uv run arq app.worker.WorkerSettings        # Run ARQ worker

# Frontend — local development
cd src-ui
npm install && npm run dev                # Run admin app (port 5173)
npm run build                             # Production build
npm run lint                              # Lint
npm test                                  # UI tests (vitest)

# Whole repo
make check                                # Everything a PR must pass: API tests (they build two real sites and fetch every file their pages ask for), the generator's tests (all ten theme pages rendered and compared with recorded markup, and the view of a site's page), UI lint, type-check, UI tests (Docker must be running; needs `npm ci` done in src-generator and src-ui)
make check-image                          # Build the API image and start it with no network (needs the network to build)
make tidy                                 # Stop and remove this repo's dev containers + network (keeps volumes and data)
```

**A Linux machine without the Docker daemon:** the `make` targets use rootless Podman's socket when there is no usable Docker socket (`Makefile`); for a bare `docker compose` or `pytest` set `DOCKER_HOST=unix:///run/user/<uid>/podman/podman.sock`. Host ports of the dev stack are set with `DEV_*_PORT` in `.env`. A real model without a key: a local one through `ANTHROPIC_API_BASE` in `.env`, see `docs/superpowers/plans/2026-12-18-build-order.md`.

## The API/worker image fetches nothing at start

`vitae-api` and `vitae-worker` run what the image holds. `UV_NO_SYNC=1` stops `uv run` installing anything, and LiteLLM's model table (output limits among it) is downloaded by the build, not at start: it replaces the copy in the installed package and `/app/model-table.json` records where and when it was taken. A Claude model newer than that table gets LiteLLM's 4096-token default until the image is rebuilt. Python packages come from the standard index.

**Run `make check-image` by hand after changing a Dockerfile, a compose file or the dependencies** (`pyproject.toml`, `uv.lock`, the generator's packages). It builds the image and fails if the production commands cannot start with no network, or ask a proxy for anything while starting. The deploy workflow runs the same check before it pushes the image. `make check` only reads the files (`tests/unit/test_image_start.py`), so it stays quick and offline.

## Positions at one employer

Work entries stay a flat list in the profile; grouping is worked out when shown, in `app/services/employers.py` only, so the Profile page, the sites and the resumes agree. Two entries are one company when their names are equal after case, accents, "&", dots, a leading "the" and trailing legal forms (Inc, LLC, Ltd ...) are removed; `+` and `#` stay ("C", "C++", "C#" differ), a combining mark goes only after a Latin, Greek or Cyrillic letter, and placeholder names (Confidential, Various, N/A ...) are never grouped automatically; the rule leans to keeping apart. A work entry may carry `employer_group` (at most 64 characters): where set it alone decides who is grouped with it. It is never printed and never sent to a model: `strip_groups` removes it from what goes to a prompt, and `with_groups_from` gives entries a model returned (a tailored profile, a resume) the grouping of the original by matching company, title and start date. Inside a company the order is current first, then by end date, then by start date, newest first; positions without readable dates come last. A company with one position renders as it always did (the recorded output in `src-generator/__tests__/themes/__recorded__/` and `src-api/tests/unit/recorded_resumes/` must not change). Resumes add the styles for a grouped company (`templates/resume/grouped.css` and `<theme>.grouped.css`) only when there is one.

## Profile writes and stale resumes

Every profile write (PUT, PATCH, a section, a synthesis, an accepted proposal, a put back of an earlier version) goes through `profile_service.write_profile`: it locks the row (`SELECT ... FOR UPDATE`), writes, and marks resumes stale in the same transaction, only when the data really changed; a write that changes nothing leaves `updated_at` alone (the portfolio looks out of date by it). A resume still `queued` is not marked; the worker clears `stale` when it starts on a resume, so a change made while it works marks it again. The portfolio keeps its resume link when the resume is stale (`has_public_resume` does not look at `stale`). A synthesis is stored only if the profile's data is still what it was when the AI call began. A write that passes `keep=<reason>` first stores the old data as a version (see "The text box and the earlier versions"). The site job reads the profile and its own date together under a short `FOR SHARE` lock, as the resume job claims, never held over the AI call or the build.

## Editing a section

- **The rules are on the server only**, in `app/services/section_rules.py`; the form shows the 422 beside its fields (`detail`: a list of `{loc, msg}`, `loc` is `[index in value, field]`, for basics `[field]`). Only new or changed entries are cleaned (trimmed, `example.com` completed to `https://example.com`) and checked, and a value already stored in that field is never refused; unchanged entries are stored as they were, unknown fields included, and so is an unchanged field of a changed entry. A date form accepted here must also print right in the generator's `DateRange`, which takes apart only `2015-03` and the like. The same request sent twice ends in 200 both times, so a save whose answer was lost can be sent again.
- **One form for all ten sections** (`src-ui/src/components/profile/`), driven by `section-defs.tsx`; a field added to an entry type and not described there breaks the type-check. Open forms live above the pages (`contexts/profile-forms-context.tsx`) and in the tab's `sessionStorage` under the person's id, so typed text survives another page, a reload and an expired sign-in; Log out clears those of its own tab, and another tab's are removed, never shown, when somebody else signs in there. A kept form is completed on loading (`lib/profile-forms-storage.ts`), since it may come from an older version of the app.
- `basics.photo` is never published: the address on a site comes only from an uploaded photo.

## The text box and the earlier versions

- **A proposal saves nothing.** `app/services/profile_refiner.py` gives the model the profile (no `employer_group`, no `basics.photo`), today's date and the instruction, and asks for only the sections that change, each complete (basics: only the changed fields, null removes). Each section the model returns goes through `section_rules.prepare` and `compose`, so what is proposed is what Accept stores; the page gets only sections that really differ (`same_section`), in the shape of `base` (the fields the app knows, `employer_group` among them; Accept puts the unknown fields back from what is stored). An answer that is not JSON, not an object of known sections, or refused by the rules is sent back once with the places and sentences (never the typed text); wrong twice ends in a sentence, and nothing is changed. A stored section that itself does not fit the rules ends at once, without a second call. `employers.stored_groups_from` gives entries back only the grouping that was stored (never one the model wrote, and none when nothing was stored): matched in passes, strictest key first, then by place only for a company renamed (equal length, both unmatched, and the same title and the same start date, present on both sides; a different position put in that place stands alone), and a new position at a company whose stored positions share one group joins it.
- **Accept** (`profile_service.accept_proposal`) is built like `save_section`: every section of the stored profile must equal `base` by `same_section`, or it is a conflict; if composing gives what is stored, it is a success that keeps nothing. The photo in a proposed basics is always the stored one.
- **Versions** (`profile_versions`, migration 012): `write_profile(..., keep=reason)` stores the old data verbatim in the same transaction, only when the data changes and there was a profile, and deletes all but the newest 20 of that person. Kept before an accepted proposal, before a synthesis replaces a profile and before a put back; not before an edit by hand. The photo, the guidance and the date of the last synthesis are not part of a version. To go back to an image without the table: `alembic downgrade 011` in the new image first (it loses the kept versions, not the profile).
- **What the model call reports.** `llm_service.LLMError` has a `kind` (`no_key`, `key_refused`, `no_credit`, `too_many`, `too_long`, `not_found`, `timeout`, `unavailable`, `cut_off`, `declined`, `empty`, `refused_request`, `other`) and a plain sentence; `classify_error` decides by the provider's own error type first (LiteLLM turns a 402, an Anthropic 403 and a 422 into a connection error with status 500), then by LiteLLM's class; for a 429 the provider's own code (`insufficient_quota`, `rate_limit_exceeded`, taken from the error LiteLLM kept, since its text for OpenAI has the sentence only) decides before the words. An error of no known kind (`other`) gets a fixed sentence and the log only its class and HTTP status; OpenRouter's moderation 403 is `declined`. `content_filter` is a refusal and its partial text is thrown away; `model_context_window_exceeded` and `pause_turn`, which LiteLLM 1.83.0 reads as `stop`, are added to its finish-reason table as `length`. LiteLLM's `telemetry` is off. The refine path logs the person's id and the kind of failure only, never the instruction, the profile, the answer or the provider's words.
- The database engine is made with `hide_parameters=True` (`database.make_engine`): SQLAlchemy would put the bound values, a whole profile among them, in a database error's text, which uvicorn logs at any level. The worker's own engine sets it too; the migrations' does not, no migration binds a person's text. A stream's AI call is ended by `profile._end` when the stream ends or the client leaves: cancelled if running, awaited if done, so that a failure is retrieved and asyncio logs no "never retrieved" traceback.
- Tests read LiteLLM's real answers against a local server that speaks the Messages API (`tests/fake_messages_api.py`, `ANTHROPIC_API_BASE`).

## A resume's and a site's own content

Every resume and site made since migration 014 keeps what it shows, apart from the profile: a profile change never changes it. Both can be edited on their page in the app, at `/app/resumes/:id` and `/app/sites/:id`, with their earlier versions (stages E1 to E5 of `docs/superpowers/plans/2026-12-18-build-order.md`); the plan for editing on the page has the rules and their reasons.

- **Where:** `resumes.tailored_content` (with `basics` and each position's `employer_group`) and `sites.content` (the shape of a profile after tailoring, without `basics.photo`). The worker writes a resume's in the transaction that says `ready`, with `revision` +1 (`pdf_revision` is the revision its PDF shows); a site's in the transaction that copies its pages into the public folder (`_store_site_content`), so that the stored text is the one visitors see also when something after it fails or the site was asked for again meanwhile (with another choice of documents, or with a saved text waiting, neither happens). What is stored is what was printed. A job that published nothing stores nothing. A resume of `revision` 0 was made before migration 014: `resume_generator.stored_content` completes it from the profile when it is read, and throws away a `basics` the model wrote. A site without `content` was made before it too. `output_versions` (migration 014) holds what a save replaced, the newest 20 of each resume or site.
- **`app/services/content_rules.py`**, for both kinds: `normalise` never fails and brings what a model wrote (or an older row holds) into shape, known fields only; `shape` is for a draft that is only shown: strict, and it keeps empty texts so that indexes stay; `check` is for what a person saves. The fields of a site are those of `section_rules` plus what `profile_transform` prints besides (`experience.location`, `projects.url`): a field newly printed has to be known there, or it vanishes from the public page. An answer with nothing usable in it fails the job, and so does a site's tailored answer in which a whole section cannot be read (`lost_sections`); for a resume the log names the section.
- **Saving** (`app/services/output_content.py`): `save_resume` locks the resume's row and only reads the profile (`write_profile` locks the profile before the resumes). What equals the stored content, both trimmed (`content_rules.tidied`, which also drops a position with nothing but a company name that another one of its group says), is a success that writes nothing, whatever revision it names, so a save whose answer was lost can be sent again; another revision is a conflict; otherwise the old content goes into `output_versions` and the new one gets `revision` +1, in one transaction. `status`, `stale` and `generated_at` stay (`generated_at` decides which general resume is the portfolio's).
- **Put back** (`output_content.put_back_version`) goes through the same function as a save, `_replace_content`: the version already is the text: success, nothing kept; another revision: conflict; otherwise the present text is kept with reason `put_back`. A version without a name can be put back, though it could not be saved. The card in the app (`page-editor/versions.tsx`) has Put back off while the page has unsaved changes.
- **The new PDF** (`render_resume_job`, no AI, `RENDER_SECONDS`): `status` stays `ready` and the old PDF stays, public copy included, until the new one replaces it. The file and `pdf_revision` change together with the row locked; a failure writes only `render_error`, and only at the revision that failed. `pdf_revision < revision` without `render_error` means it is being made; 10 minutes after `render_asked_at` the API says it was not made. It is queued with `enqueue_render`, never `enqueue_job`, which would make the resume `failed` when Redis is away.
- **Marks:** `render_resume_view` gives the app the resume with `<span data-edit="experience.0.bullets.2">` around each value (the content's own names and indexes) through the `edit` function of the templates. A heading over several positions also names the other places that hold the same company (`data-with`): typing in it writes them all. With marks only, the templates also write `data-item` (entries, sections), `data-company="0 2"` (the indexes of a company's positions; the companies stand in the order shown) and `data-add="awards"` (a section with nothing in it), and a field that is there and empty (`""`) has an empty mark, while a missing one has none: the functions `has`, `item`, `company`, `add`, `dates`. `render_resume_html` without marks writes the same page without any of it: a PDF never holds a mark.
- **The frame** (`src-ui/src/components/page-editor/frame.tsx`) has `allow-same-origin allow-scripts`: WebKit needs `allow-scripts` to deliver events to the parent's listeners. What keeps scripts from running is the Content-Security-Policy meta the server puts first in the head; the frame shows no document without it. The document is loaded once; a later view is put into it in place.
- **Adding, moving, removing** (`draft.ts`, `experience-rules.ts`, the strip `toolbar.tsx`): pure functions, each one undo step that also says where the cursor goes. What is special about a section is named in the shape (`resume-shape.ts`), never in `draft.ts`. Companies stand in the order of the list and can be moved; positions inside one are sorted by date, so they cannot. A heading over several positions renamed keeps them together (one `employer_group`); one position renamed joins a company of that name, stays with those it shares a group with, or loses its group.
- **Holding:** after such a step the indexes of the page shown no longer fit the draft. Until the new view is there nothing typed goes into the page: it goes into the draft at the step's target (`onHeld`), and the cursor goes there with the view. The page shown stays as it was meanwhile, so a press on a text means the text seen there: `placeOf` finds it in the draft, and where that is not certain the press does nothing. What a key or a press does is drawn before the next key (`flushSync`: the frame's events are not React's), and a view that comes for an earlier step ends nothing. Tried with a real browser typing at 0 ms a key; jsdom does not show these faults.
- **The cursor's text** is settled (`settle`: grouping, dates) when it is left, at every operation and before a Save. The buttons never take the focus out of the page; `finishWord` ends the word an input method is in the middle of, which on a phone is nearly always.
- **Typing** (`page-editor/draft.ts`, `contexts/drafts-context.tsx`, `hooks/use-page-editor.ts`, `hooks/use-draft-view.ts`): the draft lives above the pages and, while there is something to lose, in the tab's `sessionStorage` under the person's id; Log out clears it after a question, and another person's is removed, never shown. The page is redrawn only for a draft that is still the present one and never under a cursor that is typing; while the page shown has another structure than the draft (`sameStructure`) nothing can be typed, so that no key reaches a shifted index. A save that got no answer is kept and sent again first.

## Saving a site's text

Save and publish (`PUT /api/sites/:id/content`) stores the text and builds the public page from it, with no model. The address stays, the profile is never touched.

- **`sites.build_from`** says what the next or running build uses. `profile`: the profile, tailored for a targeted site; it replaces the text. `content`: the stored text ("publishing"); the job reads the profile for the photo only and the posting for its title and company, and leaves `content`, `revision`, `content_saved_at`, `generated_at` (the date of the profile in the site, from which "out of date" is worked out) and `tailored` alone. Regenerate and Make again set `profile`; a save and a put back set `content`; Retry keeps what it finds, except for a targeted site whose posting is gone and that has a text: it is built from the text. The app asks before a Retry that would replace saved changes.
- **`output_content.save_site`**, under the lock of the site's row, in this order: what equals the stored text is a success that writes no text (a failed site is then published from it, whatever its last try was: a saved text whose publish and later Regenerate both failed was never public); still publishing, 409; another revision, 409; refused by the rules, 422; else the old text becomes a version and the new one is queued. Conflict comes before the rules, or what another tab stored would turn untouched texts into typed ones.
- **A failed site can be saved, whatever its last try was:** anything else is a dead end when the posting is gone or the model has no credit. The text is published in the theme the row names, which is the one the view shows.
- **The rules** are `section_rules.prepare`, called by `content_rules.check_site` section by section against the stored text: only what changed is checked, and a problem's `loc` has the indexes of the draft that was sent, empty entries counted. The text is put together from the draft's entries, **never with `compose`**: that does not know a position's `location` and a project's `url`, and would take them off the public page when an entry is added or removed in the same save.
- **A saved text is not overtaken:** a build from the profile publishes and stores nothing when the row says `content` by then: a text is waiting to be published, and its own job follows.
- **While publishing** the page in the app stays open and can be typed in; only Save and Put back wait. While a site is made from the profile it cannot be opened.
- **The admin app:** one hook for both kinds, `hooks/use-page-editor.ts`; `use-resume-editor.ts` and `use-site-editor.ts` give it the calls and the shape. `site-shape.ts` makes the shape from `printed`, the part of the content's answer that says what this page shows (`site_printed.py`): a field or section not in it is `hidden`, which means kept and saved but never offered and never gone to. The text has one query key per site and is asked for again when the row's `revision` is higher than its own.

## A site's page in the admin app

`POST /api/sites/:id/view` draws a site's content with the generator's own themes, without `next build`: `services/site_view.py` runs `node <site_view_dir>/render.mjs` (10 s, three at once) with the data on stdin and gets one HTML document, the policy first in its head.

- **The renderer** is `src-generator/edit-view/`, built by `npm run build:view` into `edit-view/dist/` (not in git): the Dockerfile does it in the image, `make check` before the API's tests; run it by hand after a change to a theme when you run the API's tests alone. It is outside the type-check of `next build`, so that an error in it never stops a public site; `make check` checks it by itself. Its errors say the kind and the place, never the message, which could quote the person's text.
- **The marks** are those of a resume's view (`data-edit`, `data-with`, `data-item`, `data-company`, `data-add`). `app/lib/mark.tsx` writes them, only after the renderer has switched them on; a build never does, and the markup of a public page must not change by a byte. A theme or primitive prints a text of the person with `mark(owner, 'field')` and asks the value it got whether there is something to print, so that a field that is there and empty keeps a place. The paths come with the data: `transform_profile_for_generator(..., paths=True)`.
- A path stands once in a page: the name is marked in the heading, not in the navigation and the copyright line. Printed without a mark, so not editable: a position's location, the LinkedIn, publication and project addresses, what the theme writes itself. `services/site_printed.py` says what each theme prints on each kind of page; a test draws the pages and compares.
- **No `vh` reaches the view's stylesheet** (`build.mjs` writes 1vh as 8 px): the app's frame is as high as its page, and `min-h-screen` would make the two push each other without end.
- Which position carries a company's heading, and which share it, is decided in `employers.layout`, for resumes and sites.
- The photo: the document has a transparent picture marked `data-photo`, and the admin app puts the `blob:` address of today's photo in.
- Openable: a site with content that is not being made from the profile. One that is being published is, and a failed one too (the row names the theme of the failed try, and the view is drawn in that).
- **The fonts are those visitors see**, not always those `themes/*/fonts.ts` asks for: `next/font` gives Onyx's body Inter and Quartz's heading Inter one class, so Onyx's headings are Inter on every public page, where the theme asks for JetBrains Mono. `edit-view/fonts.ts` follows the public page, and a test compares the two with a real build.
- **A new build keeps the old text** as a version (`again`), in the transaction that stores the new one (`worker._store_site_content`), when the person had saved changes or a model wrote it. A portfolio nobody edited is only the profile, which has its own versions. A build that fails keeps the old text and makes no version.

## A resume or a site from chosen documents

`document_ids` in both resume requests, in both site requests and in `again`: missing or null is the whole profile, and then no call, prompt or result differs from before. Otherwise one more AI call ("scope", `app/services/document_scope.py`) makes a profile-shaped **source** from the chosen documents only, and `_generate_resume` and `_generate_site` use it wherever they use the profile. Rules and reasons: `docs/superpowers/plans/2026-12-18-choosing-documents.md`.

- **Columns** (migration 015, on `resumes` and `sites`): `documents` (`[{id, name}]`, no foreign key: the name outlives the document), `source`, `source_read_at` (the database's clock when the profile for it was read), `left_out` (`[{section, label}]`). The request writes `documents`; the job commits the other three as soon as the scope call is done, so a job run again does not pay twice. `stale` is then "profile changed since `source_read_at`". JSONB columns use `none_as_null`: None is SQL NULL.
- **Only these, held by code too:** the call gets the texts and the profile without `basics`, `skills` and `languages` (the profile is there so that its names, dates and wording win for an entry a document also has), never the posting; and of the profile's bullets, descriptions, outcomes, notes and technologies only what the chosen texts support (two thirds of the telling words, close together; a number does not count against it), or a bullet from another document would pass with a position both have. Contact details are copied from the profile by code, the grouping comes back with `with_groups_from`. Each entry of the answer says how the document writes its name (`as_written`, never stored); one for which neither that nor its own name stands in a chosen text is dropped, and so appears in `left_out`. A refused end date takes the start with it, or an ended job would say "Present". The resume call's answer loses what the source has nothing for (`resume_generator.only_from_source`), and so does a site's tailored answer, which is held further (a position by company and title or date, a degree by school and degree, what is left over one to one, the names of the other sections, languages) and gets its contact details from the source by code.
- Wrong answer: asked once more; wrong twice, the job ends with a sentence. The log gets counts and kinds only, never a file name.
- `llm_service.complete(max_tokens=)`: the lower of it and LiteLLM's table; no number for a model the table does not know. Only the scope call passes it.
- The source is not the content: an edit changes `tailored_content` or `content` only, and `render_resume_job` and a site's build from its text never need the documents.
- **Sites, where more can go wrong because they are made again at the same address and are public at once:**
  - `sites.documents` is the last choice **asked for**; whether the stored text came from it is told by `source_read_at`. `site_service` works out what the answers say: `documents` (what the row speaks of, null when its text was not made from them) and `documents_asked` (what a dialog opens with). Never read the column by itself.
  - A request writes the choice and nulls `source`, `source_read_at` and `left_out` in the same UPDATE as `queued`. Publishing the stored text after another making failed (Save, Put back, "Publish this text", Retry without a posting), and putting back a version from before the last new build, nulls those three and keeps `documents`: forgotten, the next Regenerate would open with the whole profile.
  - The job stores the source only while the row still is `generating`, from the profile and with the same choice, and nothing of a making that was replaced becomes public: the pages are built into a private folder (`<generation_dir>/<site id>/site`) and copied into the public one (`public_files.publish_pages`) with the row locked, only if it still names the choice the job began with and, for a build from the profile, no saved text waits to be published, or, for a build from the text, nobody asked for a new one; the text is stored in the same transaction. It never falls back to the whole profile: no model, a deleted document or an unusable answer ends in `failed`, with the old page still public.
  - A request says what its page knew: `documents_seen` (the last choice the dialog opened with) other than the row's is a 409, and so is a missing `document_ids` for a site that has a choice (a page older than that). `null` is the whole profile.
  - `generated_at` is `source_read_at`. Only a Retry uses a stored source again, with the profile's contact details of now. `tailored` is true for a portfolio made from documents, so that the next build keeps its text as a version.
  - The portfolio's resume link does not depend on the choice; the dialog says what that resume was made from.

## A change asked for in a conversation

Beside a finished resume (`/app/resumes/:id`) or a site (`/app/sites/:id`) the person asks for changes; the answer changes the draft in the browser, and nothing is stored (or, for a site, public) until Save. Rules and reasons: `docs/superpowers/plans/2026-12-18-refining-by-chat.md`.

- **Server:** `services/refiner_core.py` (tags, taking the answer apart, the one retry) and `routers/ai_stream.py` (the stream, ending the AI call, logging ids and kinds only) are shared with the Profile page's box; `services/output_refiner.py` has the checks and the resume's prompt, with one `Description` per kind of content (the site's, with its prompt, in `services/site_refiner.py`); `routers/refining.py` is what the two routes share. The model gets the source (`resumes.source` for a resume made from chosen documents, never the profile then; otherwise the profile; a site's below), the posting, the draft from the browser, the last ten turns, and `before`: the sections of the newest change as they were before it, without which "only the second one" could not be done. No transaction is open during the call.
- **The answer is read strictly:** `content_rules.normalise` drops what it does not know without a word, so an entry or a field that says something and has no place is told back once. A fault of the draft itself is not the answer's. Grouping comes back from the draft (`stored_groups_from`) or from `before`, never from the model. A position at the posting's company of which nobody spoke is refused; what is neither in the draft, the source nor the person's words is listed in `check` and shown under the answer ("Check this ..."), it blocks nothing: addresses first, then names, numbers, years of dates, and the posting's company as an issuer, a venue or in a role; a list that is cut ends with "and N more"; a title or name only reworded on an entry that is there (a translation, a shorter one) is listed in `renamed` instead, without alarm. An entry without what names it is told back, unless the draft had as many such.
- **Admin app:** `hooks/use-page-chat.ts` (the request, the turns; one hook for both kinds), `contexts/chats-context.tsx` and `lib/chat.ts` (kept like the drafts, under `vitae.chat.`, at most 30 turns; they outlive Save and Discard), `components/page-editor/chat-panel.tsx`, `changes.ts` (what to tint, and what is gone, in words). An answer is put in by `applyChange` in `use-page-editor.ts`: one undo step, held like any operation, and only if the draft still is what was asked about.
- **What a site's conversation knows** (`site_service.chat_source`, in the site's answer): `profile` when the row has no choice of documents; `documents`, `sites.source`, when `source_read_at` is set; `text` when documents were chosen and nothing read from them is there: only the site's last saved text, **never the profile**, since the person chose documents so that the rest stays away and a site is public. The panel says so. A making from the whole profile that failed clears the choice, so beside the old text the source is the profile again: the person's last word, and the panel says so while the site stands as failed. Choice and source are read in one query.
- **What a site's page does not show** (`site_printed.not_shown`) is never changed by an answer: `site_refiner.settle` gives each entry the draft's value back, leaves out a section of which nothing is shown, and names it (`not_shown`). Which entry is which is decided by `pair`: names, then company and start date, then place only when the two have something in common; an entry without a mate inherits nothing, or another job would become a current one. What is shown without a mark (`site_printed.unmarked`: LinkedIn, a position's location on a portfolio, the addresses of projects and publications, "Present" as the end of a position) may be changed; it cannot be tinted, so the answer names the new value (`unmarked`). An address has to be a web address, and one nobody said is in `check`. A test draws the ten pages and compares the three tables.
- **A site can be made anew beside its conversation:** while an answer is awaited those buttons are off; while an answer is awaited the page asks for the site's row every 5 seconds, and a making begun in another tab ends the request; the conversation remembers the revision it speaks of (`Chat.revision`), and when the stored text has a higher one that is not our own save, its turns are `replaced`: the panel says that the change may not be in the page any more. Not `undone`, which only the person does and which the model is told; the change may still stand there and be public.
- **While an answer is awaited** nothing writes into the draft: the frame is `frozen` (also while holding) and every function of the hook that writes returns. **The cursor stays in the panel:** when the panel takes the focus, a waiting cursor is let go (`releaseCursor`), and no view puts it back into the page (`focusGuard`), or a message would be typed into the resume.
- Whether a change is still there is told by the object it made: undo steps keep the objects, and a Save that replaces the draft's content moves them along (`swapNow`). A message whose request was stopped, failed, or was cut off by leaving or a reload goes back into the box.

## A posting's draft

`app/services/job_posting_extractor.py` turns a pasted text or a page into a draft that is never stored by itself. **A readable answer always gives a draft:** `to_draft` trusts no field of the model's; a missing or wrongly typed title or company, or a word like "Unknown", is `""`, and a missing description is the whole text. The page (`pages/job-posting-new.tsx`) marks what is empty and saves only when nothing is. Otherwise `ExtractionFailed` has a `kind` and a sentence, answered as 422 (500 for `other`; never a 502, which a proxy may replace), and one warning in the log names the kind, the HTTP status, the error's class, the host and the person's id: never the posting, the answer, the address's path or the key. No pydantic error of a draft may reach uvicorn, whose traceback prints the values. The page offers "Fill it in myself", with the pasted text as the description. The fetch has 25 s and the AI call 75 s, the provider library's retries included, inside the 120 s nginx gives `/api/`. The form knows which address or text it was read from: read again, what was typed stays; another posting sets the form aside whole ("Put it back"), also when reading it failed, since the requirements are saved with the form and are not shown.

## What is public, and how a job ends

- Everything under the output folder is served by nginx except `resumes/` (404). A general résumé's PDF is stored as `resumes/<user id>/general/<id>.pdf`, a targeted one beside that; `app/services/public_files.py` copies the newest ready general one to `<portfolio>/resume.pdf` (after a résumé job, a résumé delete and a portfolio build). The portfolio's download link (`has_public_resume`) is true only when there is such a PDF; it may be older than the profile.
- Deleting a site commits the row before it removes the folder; the worker checks for its row after its last write and removes the folder if it is gone, and at start removes slug-shaped folders that have no row. The start also moves general résumés stored before December 2026 into `general/` (recognised by their public copy) and removes public copies outside a portfolio (`settle_published_resumes`). Photos are published as `profile-photo/<hash>.<ext>`.
- nginx sends `Cache-Control: no-store` for everything except `/_next/static/` (one year, immutable). Deploy tries the file with `nginx -t` in a throwaway container, then restarts `vitae-public-sites`, since `up -d` does not reload a changed config.
- Each worker job ends itself at its own limit (`SITE_SECONDS`, `RESUME_SECONDS`, `DOCUMENT_SECONDS` in `app/worker.py`, one `next build` `BUILD_SECONDS`); a job cancelled by a worker shutdown leaves its row alone, since arq runs it again. `error_message` is a sentence for a person (`app/services/job_errors.py`); detail goes to the log. Rows nobody will finish are ended `failed` when read (`app/services/job_queue.py`), and enqueueing reconnects, gives up after 5 s and fails the row in the same answer.

## REST API Endpoints

### Currently Implemented

- `GET /api/health` (also `/health`) — Health check with database connectivity (503 when the database cannot be reached within 3 s)
- `GET /api/config` — Public settings (no auth): `registration_enabled`, and what the document upload accepts (`upload_extensions`, `max_upload_size_mb`)
- `POST /api/auth/register` — User registration (returns JWT)
- `POST /api/auth/login` — Login (returns JWT)
- `POST /api/auth/logout` — Logout (JWT required)
- `GET /api/auth/me` — Get current user info (JWT required)
- `POST /api/documents` — Upload documents (multipart, returns processing status; PDF, DOCX, DOC, MD, TXT, XLSX, PPTX, 10 MB each; the admin app sends one file per request; a `.doc` that is not a Word file gets 422 with the reason, a `.docx` renamed `.doc` is stored as `.docx`; `.doc` text is read by `services/word97.py` in a limited child process)
- `GET /api/documents` — List all documents (optional status filter)
- `GET /api/documents/:id` — Get document details and parsed text
- `DELETE /api/documents/:id` — Remove document and file
- `POST /api/settings/api-keys` — Save encrypted API key
- `GET /api/settings/api-keys/:provider` — Check if API key is set
- `DELETE /api/settings/api-keys/:provider` — Delete API key
- `POST /api/settings/test-connection` — Test LLM provider connectivity
- `GET /api/settings/models/:provider` — List available models from provider (502 with a sentence by the provider's status: key not accepted, no credit, too many requests, unavailable, not reached; never the exception's text, which for Gemini carries the key; the log gets the provider and the status only; Settings shows the sentence where the model list would be)
- `PUT /api/settings/api-keys/:provider/model` — Set selected model for provider
- `POST /api/profile/synthesize` — Synthesize profile via LLM (SSE stream; body `{provider}`, ends with `complete` or `error`, keepalive comments while the AI call runs; replaces the whole profile, and ends with `error` and stores nothing if the profile was changed meanwhile)
- `GET /api/profile` — Get current synthesized profile
- `POST /api/profile` — Start a profile by hand, body `{name}`; no model needed. Create only: 201 `{basics: {name}}` in the shape of `GET`, 409 "A profile already exists. Nothing was changed." (never replaces one; through `write_profile(create=True, expected=None)`), 422 with the basics rules' `{loc, msg}` list. The empty Profile page offers it beside Synthesize and says what a model would add
- `PUT /api/profile` — Replace profile data
- `PATCH /api/profile` — Partial profile update (deep merge)
- `POST /api/profile/refine` — A change asked for in plain words (SSE stream; body `{provider, instruction}`; 400 no model, 404 no profile, 422 blank or over 4,000 characters, each with a sentence as `detail`; ends with `proposal` `{base, sections, note}` or `error` `{message}`; **saves nothing**)
- `POST /api/profile/refine/accept` — Store a proposal, body `{base, sections}` as received: 200 the profile (also when it already is what this would make, keeping no second version), 404, 409 when the stored profile is neither `base` nor the result, 422 with one sentence; all sections in one transaction with the old profile kept
- `GET /api/profile/versions` — The kept earlier versions, newest first, at most 20: `{id, reason, created_at}`, `reason` being what replaced it (`refine`, `synthesize`, `put_back`); `[]` when none
- `GET /api/profile/versions/:id` — One version with its `data` (404 for an unknown id and for another person's)
- `POST /api/profile/versions/:id/put-back` — Make a version the profile; the current one is kept first. Body `{base}`: the profile the dialog compared with (in the shape of `data`; missing or not an object is 422). 200 and nothing kept when the stored profile already is that version, whatever `base` is; otherwise 409 ("Your profile was changed since this was shown. Nothing was put back.") when a section of the stored profile is not `base` by `same_section`, checked under the row's lock like Accept's, nothing written
- `PUT /api/profile/sections/:section` — Save one section (`basics` or one of the nine lists), body `{base, value}`: `base` is the section as the page opened it. Saved when the stored section equals `base`; already `value` is a success; otherwise 409 and nothing is written; 422 with every refused field and nothing written (see "Editing a section"). Compared with missing, null and blank equal; an entry with nothing in it is still an entry
- Every answer that carries the profile has `experience_groups`: indexes into `data.experience`, employers in the order to show, positions inside an employer in the order to show
- `GET /api/auth/username` — Read the username, or `null` when none is set (JWT required; read from the database, unlike `/me`, which answers from the token alone)
- `PUT /api/auth/username` — Set/update username (JWT required; 409 when somebody has the name, or has a portfolio at that address: a portfolio keeps the address it was first made with)
- `POST /api/job-postings` — Create/save job posting (JWT required; 422 with a sentence for a blank title, company or description, a name over 255 characters or an address over 2048; `PUT` the same for what it is sent)
- `POST /api/job-postings/from-url` — Scrape URL, LLM extract, return draft (JWT required; see "A posting's draft")
- `POST /api/job-postings/from-text` — Parse pasted text, LLM extract, return draft (JWT required)
- `GET /api/job-postings` — List all job postings (JWT required)
- `GET /api/job-postings/:id` — Get single job posting (JWT required)
- `PUT /api/job-postings/:id` — Update job posting (JWT required)
- `DELETE /api/job-postings/:id` — Delete job posting (JWT required)
- `POST /api/sites/portfolio` — Generate portfolio site (JWT required; optional `document_ids` as for resumes, 422 with a sentence, and with it 400 when no model is set up; optional `documents_seen`, 409 when the choice on the row is another; 409 too when `/<username>` is another person's portfolio, 400 without a username; a person with a portfolio regenerates it at its address, whatever their username is now)
- `POST /api/sites/targeted` — Generate targeted site for a job posting (JWT required; the same 409, `document_ids`, 422 and 400). Without a model it is built from the whole profile: the worker sets `sites.tailored` false (true when tailored, null for portfolios and sites made before migration 013), and the Sites page and the dialog say it is not tailored
- `GET /api/sites` — List all sites with stale detection, `job_posting_title`, `job_posting_company`, `has_content` (it can be opened when it is not being made), `revision`, `edited` (the person saved changes since the last build from the profile), `build_from`, `documents` (the documents the row speaks of: of the making under way or failed, else of the stored text; null for the whole profile or when not known), `documents_asked` (the last choice, for the dialogs), `left_out`, `step` (`reading` while the chosen documents are read) and `chat_source` (what its conversation may use) (JWT required)
- `GET /api/sites/:id` — Get site details, the same fields (JWT required)
- `GET /api/sites/:id/content` — What the site says: `{content, revision, edited, printed}`, `printed` being the sections and fields its page shows with a place to edit them (JWT required; 409 while it is being made from the profile, not while it is published; 404 with a sentence when it has no text; stores nothing)
- `PUT /api/sites/:id/content` — Save and publish, body `{revision, content, reason}` (`edit` or `chat`): 200 the new state with the row as `site`, 409 when it was changed since, is being made or is still being published (a sentence each), 422 with a `{loc, msg}` list; then the page is built from the text, no model (JWT required)
- `GET /api/sites/:id/versions` — What the site said before each save, put back or new build, newest first, at most 20: `{id, reason, created_at}`, `reason` being what replaced it (`edit`, `chat`, `put_back`, `again`) (JWT required)
- `GET /api/sites/:id/versions/:vid` — One version with its `content` (404 for another site's or person's)
- `POST /api/sites/:id/versions/:vid/put-back` — Body `{revision}`: 200 and 409 as for the save; published like one (JWT required)
- `POST /api/sites/:id/view` — A draft as the site's page with marks, body `{content}`, answer `{html}` (JWT required; stores nothing; 404 and 409 as for `content`, 422 with a `{loc, msg}` list, 503 when it could not be drawn)
- `POST /api/sites/:id/again` — Make a targeted site anew from the profile and the posting, at its address and in its theme; optional body `{document_ids, documents_seen}` (JWT required; one AI call, two with documents; 400 for a portfolio, or for documents without a model, 422, 409 while it is being made or when the posting is gone)
- `POST /api/sites/:id/retry` — Run a failed site again, portfolio or targeted, from what its last try was made from (see "Saving a site's text") (JWT required; 409 unless it failed)
- `POST /api/sites/:id/refine` — A change asked for in a conversation (SSE stream; body, refusals and events as for a resume; 404 and 409 as for the site's `content`, so it works while a saved text is being published; **stores and publishes nothing**) (JWT required)
- `DELETE /api/sites/:id` — Delete targeted site and output files (JWT required)
- `POST /api/resumes/general` — Generate general resume PDF (JWT required; optional `document_ids`, 1 to 50 of the person's own documents that have text, together at most 400,000 characters, else 422 with a sentence; 422 too for an unknown theme; 400 "No AI model is set up. Add a key and choose a model in Settings." and no row when no model is set)
- `POST /api/resumes/targeted` — Generate targeted resume PDF for a job posting (JWT required; the same 400, `document_ids` and 422)
- `GET /api/resumes` — List all resumes with `stale` (made before the last profile change) and `on_portfolio` (the PDF visitors can download from the portfolio: the newest ready general resume, its PDF published in the portfolio's folder, and the generated `index.html` containing `href="resume.pdf"`, which every theme writes) and `newest_general` (the one a portfolio offers once it is generated) and `pdf_behind` (the PDF does not show the last saved text), `documents` (the choice, null for the whole profile), `left_out`, and `step` (`reading` while the chosen documents are read; the status is `tailoring`) (JWT required)
- `GET /api/resumes/:id` — Get resume details (JWT required)
- `GET /api/resumes/:id/content` — What the resume says: `{content, revision, pdf_revision, render_error, pages, page_target, public}` (JWT required; 409 while it is being made, 404 when it failed or has no text; stores nothing). `public`: its PDF stands at the portfolio's address, linked or not, so a new one is public at once
- `PUT /api/resumes/:id/content` — Save, body `{revision, content, reason}` (`edit` or `chat`): 200 the new state in the same shape, 409 when it was changed since, 422 with a `{loc, msg}` list; then a new PDF is made (JWT required)
- `GET /api/resumes/:id/versions` — What the resume said before each save or put back, newest first, at most 20: `{id, reason, created_at}`, `reason` being what replaced it (`edit`, `chat`, `put_back`); 404 and 409 as for `content` (JWT required)
- `GET /api/resumes/:id/versions/:vid` — One version with its `content` (404 for another resume's or person's)
- `POST /api/resumes/:id/versions/:vid/put-back` — Body `{revision}`: 200 in the shape of `content` (also when the text already is that version, nothing kept then), 409 when it was changed since; then a new PDF is made (JWT required)
- `POST /api/resumes/:id/render` — Make the PDF again from the stored text, when it is behind (JWT required)
- `POST /api/resumes/:id/view` — A draft as marked HTML, body `{content}`, answer `{html}` (JWT required; stores nothing; 422 with a `{loc, msg}` list for a wrong shape or more than 300 kB)
- `POST /api/resumes/:id/refine` — A change asked for in a conversation (SSE stream; body `{provider, message, content, turns: [{you, answer, undone}], before}`; before the stream 404 and 409 as for `content`, 400 no model, 422, each with a sentence; ends with `change` `{sections, note, check, renamed, unmarked, not_shown}`, where a section that is empty now is `null` and the last two are always empty for a resume, or `error` `{message}`; **stores nothing**) (JWT required)
- `GET /api/resumes/:id/download` — Download resume PDF (JWT required)
- `DELETE /api/resumes/:id` — Delete resume and PDF file (JWT required)
- `POST /api/profile/photo` — Upload profile photo (JWT required; 422 with a sentence and nothing stored for an image that cannot be read)
- `DELETE /api/profile/photo` — Remove profile photo (JWT required)
- `GET /api/profile/photo/file` — Get profile photo file (JWT required; `Cache-Control: no-store`). The Profile page fetches it with the app's client (the header, never a token in an address) and shows it through a `blob:` URL (`hooks/use-profile-photo.ts`); an `<img>` pointed at the address gets 401
- `POST /api/preview` — Start theme preview (JWT required)
- `GET /api/preview/:id` — Get rendered preview (unguessable ID)
- `DELETE /api/preview/:id` — Clean up preview data (JWT required)

## Database

- Schema managed by Alembic migrations in `src-api/migrations/versions/`
- Migrations run automatically on API startup (via `alembic upgrade head` in the lifespan hook)
- **Current tables**: `users`, `documents`, `api_keys`, `profiles` (includes `photo_path` for uploaded profile photo), `job_postings`, `sites` (`tailored`, migration 013; `content`, 014; `documents`, `source`, 015), `resumes` (the same of 015), `profile_versions`, `output_versions` (014)

All tables use UUID primary keys and automatic timestamps.

`api_keys.selected_model` holds the provider's own model id as its model list gives it (`claude-sonnet-5-5`; for OpenRouter `anthropic/claude-3.5-sonnet`). Every AI call turns it into LiteLLM's `provider/model` form through `llm_service.resolve_model` / `litellm_model`, never by hand.

To create a new migration:
```bash
cd src-api
uv run alembic revision --autogenerate -m "description"
```

## Authentication Flow

1. User registers via `POST /api/auth/register` (email + password)
2. Password hashed with bcrypt and stored in PostgreSQL
3. User logs in via `POST /api/auth/login`
4. Server returns JWT token (24-hour expiration)
5. Frontend stores token in localStorage and loads a new page: signing in and out both go through `changePerson` (`src-ui/src/services/api.ts`), and a page sends requests only for the person it was opened for, so an old page's uploads and answers never reach the next person
6. Protected endpoints require `Authorization: Bearer <token>` header
7. `get_current_user` dependency validates JWT on each request

## Environment Variables

See `.env.example` for the full list. Key variables:

```
# Required
POSTGRES_PASSWORD=        # Database password
SECRET_KEY=               # Encryption key (32+ chars)
JWT_SECRET=               # JWT signing key (32+ chars)
REGISTRATION_ENABLED=     # Public sign-up gate. Prod: false. Dev: true.

# URLs (for CORS and link generation)
SITE_URL=                 # Public sites base URL (e.g. https://resume.joe.com)
ADMIN_URL=                # Admin app base URL (e.g. https://app.resume.joe.com)

# LLM providers (all optional)
ANTHROPIC_API_KEY=
OPENAI_API_KEY=
GEMINI_API_KEY=
OPENROUTER_API_KEY=
OLLAMA_URL=               # Default: http://localhost:11434

# Site generation (set by Docker Compose, or override locally)
GENERATION_DIR=           # Temp build I/O (default: /data/generation)
OUTPUT_DIR=               # Static file output (default: /data/output)
```

## Testing

- **Framework**: pytest + pytest-asyncio
- **Unit tests**: `tests/unit/` — fast, no external dependencies
- **Integration tests**: `tests/integration/` — uses `testcontainers` (spins up real PostgreSQL)
- Tests are written with the code (test-first when it helps); nothing is committed red

```bash
# Run unit tests (fast)
cd src-api && uv run pytest tests/unit/ -v

# Run integration tests (needs Docker)
cd src-api && uv run pytest tests/integration/ -v

# Run all tests
cd src-api && uv run pytest -v
```

## Development Workflow

The unit of work is what fits sanely in one session. Size the process to the work:

- **Small and clear** — just do it.
- **Medium** — agree the approach in chat (or plan mode) first, then build.
- **Multi-session or hard to reverse** — write a short spec for Joe to read in `docs/superpowers/specs/`, then a lean plan in `docs/superpowers/plans/`. (The directory name is historical; existing files stay where they are.)

Practices:

- Write tests with the code, and end every task green on the suite that covers it.
- Get onto the real stack early: the live dev stack or the device is where specs and reviews miss things.
- Before opening a pull request, run `make check` and get one independent review of the whole branch (`/code-review`).
- One pull request per sitting. A merge to `main` deploys to the VPS unless it changes only documents (`paths-ignore` in `.github/workflows/deploy.yml`), so merging is Joe's call.
- Before building from a plan written in an earlier sitting, re-read it against the current code and correct it first.
- At the end of a session run `make tidy`; it stops and removes this repo's dev containers and network (volumes and data are kept).

Design spec (revival): `docs/superpowers/specs/2026-03-30-project-revival-design.md`

Choosing documents for one resume or site, refining by chat and editing on the page were built in nine stages, all done; the rules and their reasons start at `docs/superpowers/plans/2026-12-18-build-order.md`.

## Current Phase

**Phase 3e-B (Deployment) is complete.** Vitae deploys to a VPS behind Pangolin/Traefik via push-to-main GitHub Actions. The API/worker image now bundles Node 20 + the Next.js generator (closing the long-standing "Node not in worker" gap). Registration is disabled in prod by default (`REGISTRATION_ENABLED=false`); accounts are created via the `python -m app.scripts.create_user` CLI inside the running container. See `docs/deployment.md` for the deploy runbook.

**Previous phases:**
- Phase 3e-A (Polish Features) — live preview, profile photo upload, conditional resume download
- Phase 3d (Resume PDF Generation) — LLM-tailored resumes with WeasyPrint, 6 theme templates, two-pass page fitting
- Phase 3c (Theme Design) — 5 site themes with content primitives composition architecture
- Phase 3b (Admin UI) — full React admin app rebuild with shadcn/ui
- Phase 3a (Sites & Generator Wiring) — backend pipeline, job postings, site generation, public Nginx
- Phase 2b (Profile & Settings) — profile synthesis, API key management, document parsing
- Vitae rename (2026-04-09) — cross-cutting rename from "Professional Website Builder"

**Phase 4 (End-to-end testing)** is deferred. See `docs/future-work.md` for all deferred items.

## CRITICAL NOTES

### Security: .gitignore Maintenance

**Always check and update `.gitignore` when adding new frameworks, libraries, or components.** Ensure:
- `.env`, `.env.local` and similar are excluded
- API keys and secrets are never committed
- Framework artifacts excluded (`.next/`, `__pycache__/`, `node_modules/`, etc.)
- Docker runtime artifacts excluded (`docker-volumes/`, `postgres-data/`, etc.)

### Never Commit Secrets

- Never commit `.env`
- Parameterized queries only — SQLAlchemy handles this automatically
- Encryption keys must be randomly generated (see `.env.example` instructions)

### Agent Usage for Complex Tasks

When working on multi-step or specialized tasks, create agents with specific expertise. Use the Task tool with appropriate subagent types. Launch agents proactively, in parallel when tasks are independent.

## Troubleshooting

```bash
# View all service logs
docker compose --profile dev logs -f

# Check specific service
docker compose --profile dev logs api-dev

# Check API health
curl http://localhost:8000/health

# Access database shell
docker compose --profile dev exec postgres-dev psql -U vitae vitae

# Rebuild without cache
docker compose --profile dev build --no-cache
```
