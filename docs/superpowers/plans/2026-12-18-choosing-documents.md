# Choosing Which Documents Feed One Resume or Site — Implementation Plan

**Goal:** When making a resume or a site, the person can choose which of their documents it is made from. Without a choice everything works as today.

**Architecture:** One extra AI call ("scope") turns the chosen documents into a profile-shaped **source** for this one resume or site. The rest of the pipeline gets the source where it gets the profile today. The source and the choice are stored with the resume or site.

**Read first:** `CLAUDE.md`, then the code named in each stage. Written against `main` at 1ce236a; D1 re-read against 14f3421 and corrected there, D2 against 14975ca.

**Related plans:** [building order](2026-12-18-build-order.md); [editing on the page](2026-12-18-editing-on-the-page.md), which holds the rules all three follow; [refining by chat](2026-12-18-refining-by-chat.md), which reads the `source` made here.

The decisions marked **SETTLED** were settled on 2026-12-18 as this plan recommended; what another answer would change is kept beside each.

---

## What the app does today

- A document is stored as a file and as text (`documents.parsed_text`). Documents reach anything else in one way only: **Synthesize** sends the text of **all** documents with status `completed` to the model in one prompt (`profile_synthesizer.synthesize_profile`) and the answer replaces the whole profile.
- The profile does not say which document a fact came from, and nothing on the screen does. What a document held and the profile left out is not used anywhere.
- Resumes and targeted sites are written by the model from the profile and the posting; a portfolio is the profile without an AI call. None of them reads a document.
- So a choice of documents cannot be made by filtering what is stored. It needs the documents' texts again, for this one output.

## What the person sees and does

1. The dialogs for a general resume, a targeted resume, a portfolio and a targeted site have a new line, **Made from**: "My whole profile" (chosen at first, as today) or "Only these documents".
2. The second choice opens the list of documents with tick boxes, none ticked, newest first. Documents without text are shown greyed with the reason. At least one has to be ticked.
3. Under the list: "Uses only what these documents say. Your name and contact details, and corrections you made in your profile, are kept."
4. While it is made, the row says "Reading your documents…" first, then goes on as today.
5. The finished row says "Made from 2 documents", with their names on the resume's or site's own page. There, **Left out** lists the positions, projects and other entries of the profile that the chosen documents do not support, so that a choice that dropped too much is seen at once.
6. A portfolio remembers its choice: Regenerate opens with the same documents ticked.
7. A chosen document that is deleted later changes nothing that is already made. Its name stays on the row. Making the thing again asks for a new choice.
8. With no model set up the second choice is greyed, with the sentence the app already uses for resumes.

**SETTLED 1: choosing means only these.** What no chosen document supports is left out. The other reading, not taken, was **mostly these**: the whole profile stays the base, and the chosen documents add detail and weight. With that answer the scope prompt changes ("start from the whole profile; add detail from these documents; put what they support first"), the Left out list goes, and the sentence under the list changes. Data, routes, dialogs, worker and stages are the same.

**SETTLED 2: the portfolio can have a choice too.** (If not: its dialog gets no new line; nothing else changes.)

## The rules

1. **No choice, no change.** With "My whole profile" no new call is made, and prompt and result are those of today. `documents` is null.
2. **Facts only from the chosen documents.** (And never from the posting: in the walk of 2026-12-18 a small model made the posting's own title and company into a past job, in the resume and in the site. The scope call therefore does not get the posting at all. `left_out` has a counterpart in the tests: a position that stands neither in the profile nor in a chosen document.) The model gets their texts and the profile. The profile is there for one purpose: where both speak of the same position, project or certificate, the profile's names, titles, dates and wording win, because the person may have corrected them.
3. **Contact by code, not by the model:** `name`, `email`, `phone`, `location`, `linkedin`, `website` are copied from the profile. `title` and `summary` come from the answer.
4. **What was typed in by hand and stands in no chosen document is left out,** and named under Left out. It is not possible to tell "typed by hand" from "from another document": the profile does not keep that.
5. **Grouping of employers** comes from the profile: `employers.strip_groups` before the prompt, `employers.with_groups_from` on the answer.
6. **The source is not the content.** `source` is what the resume or site was made from and stays as it was; `tailored_content` and `content` are what it shows and can be edited (rule 1 of the editing plan). A chat reads both.
7. **Nothing reaches the profile,** nor the profile's earlier versions.
8. **Stale as today.** A profile change marks a resume or portfolio made from documents as out of date too: corrections come from the profile. A new or deleted document marks nothing.

## Data

Migration **015** (stage D1, both tables, so that D2 needs none). Nullable, no row rewritten; resumes and sites already made stay as they are and read as "My whole profile".

| Table | Column | Meaning |
|---|---|---|
| `resumes`, `sites` | `documents` jsonb, null | the choice, `[{id, name}]`, at most 50; null: the whole profile |
| `resumes`, `sites` | `source` jsonb, null | what the scope call made, in the shape of a profile; null: the profile itself |
| `resumes`, `sites` | `source_read_at` timestamptz, null | the date of the profile that went into `source` (the database's clock, read with the profile) |
| `resumes`, `sites` | `left_out` jsonb, null | `[{section, label}]`, worked out by code |

The models write SQL NULL for None (`none_as_null`), not JSON `null`. `documents` is not a foreign key on purpose: the name has to outlive the document. **Downgrade 015** drops the columns; what was made stays and looks as if made from the whole profile.

**What a row of a site says about its text** (D2). `documents` is the last choice **asked for**; the text of a site may be from an earlier making, when the last one failed or an earlier version was put back. So `source_read_at` decides: null on a finished site means "this text is not made from them". The API answers `documents` (what the row speaks of: the choice while it is being made, or when that failed; otherwise the choice the text was made from, or null) and `documents_asked` (what a dialog opens with). Were the choice itself forgotten, the next Regenerate would open with "My whole profile" and one press would publish what had been left out on purpose. `sites.tailored` is true for a portfolio made from documents as well: a model wrote it, so a new build keeps it as an earlier version.

**Who writes what, and when.** The job gets only the row's id, so the request writes the choice: `documents` as chosen, and `source`, `source_read_at` and `left_out` set to null, in the same transaction as `status='queued'`. The job commits `source`, `source_read_at` and `left_out` as soon as the scope call is done, before anything else. So a job that runs again (a Retry, or arq after a restart) finds `source` and does not pay twice, and a new request never uses the source of the one before.

**A reused source keeps its date.** With `documents` set, a site's `generated_at` is `source_read_at`, not the time of the retry, and a resume's claim does not simply clear `stale`: it sets `stale` to whether the profile has changed since `source_read_at`. (A resume has no Retry; its source is used again only when arq runs the job again.) The claim reads the profile and the clock under its lock, so that source, date and `stale` speak of the same moment. Otherwise an edit made in between would never be noticed.

**What the row says meanwhile:** "Being made from 2 documents" while queued or at work, "Making it from 2 documents failed" when failed, "Made from 2 documents" only when ready. The first two only with `build_from='profile'`: an edit being published goes through the same states and says "Publishing…". An older portfolio stays online during all of it, as today.

## The scope call

`services/document_scope.py`, built like `profile_refiner.py`: the system prompt says what is data and what is a rule; each document in `<document name="…">`, the profile in `<profile>`, closing tags in the texts broken with `_tag_safe`; the answer is checked by `ProfileData` and cleaned with `section_rules` (an entry the rules refuse loses the refused field, it does not fail the job: nobody is there to correct it); wrong once, asked once more with what was wrong; wrong twice, the job ends with a sentence. The log gets ids and the kind of failure only.

**Shape first, then the rules.** `content_rules.normalise("site", …)` runs before anything is judged (a year written as a number is no reason to pay for a second call). Asked again only for: no JSON, no object, nothing usable, a section that cannot be read (`lost_sections`). `section_rules` gets the profile's section as its base, so that what the profile already holds is not refused. In positions, education and volunteer work a refused end date takes the start with it: a start without an end is printed as "Present".

**"Only these" is also held by code.** The call does not get the profile's `basics`, `skills` and `languages` at all: a summary speaks of everything the person ever did. For the rest a model may still copy an entry that no chosen document mentions, or make one up. So each entry of the answer also says how the document writes its name (`as_written`, checked and thrown away), and an entry is dropped when neither that nor its own name stands in a chosen text (without case, accents, spaces and punctuation, since a PDF's text breaks words; names under five characters as whole words only). A position is not kept for its title alone when its company is one of the profile's. **The profile's free text goes into the prompt only where the chosen texts support it** (since D2, for resumes too): a bullet, a description, an outcome or a note of which less than two thirds of the telling words stand in a chosen text close together is not sent, and a technology only when it is named there; a number does not count against it, since a corrected number is the usual correction. Otherwise a bullet that came from another document passes when its position stands in a chosen one. A corrected bullet shares most of its words with the document, so corrections still win. What is dropped stands under Left out, if the profile has it; a skill or language that a chosen text or the source does name is not listed there. The call that then writes the resume is held to the source too: it is told so, and code drops a section the source has nothing for (but the summary and skills) a position or degree of which neither name is like one of the source's, and a job at the posting's company that the source does not have. In the walk a small model had made up a degree there.

`left_out(profile, source)` is code: entries of the profile that no entry of the source matches, **one to one**: a position by company with title or start date, never by company alone (the looser keys of `employers.with_groups_from` would hide a dropped job at an employer with two), the others by name, skills one by one; compared without case and accents.

**For a site** (D2) the same call, with a site's words. The call that then tailors it is held to the source like the one that writes a resume, and further, since a site is public at once: a position stays by its company together with its title or a date, a degree by its school together with the degree, the field or a date, and what is left over one to one against what the source has left over ("Sr." for "Senior", a company's name written out), so that an invented second position finds nothing to match; a certificate, project, publication, award or volunteer entry of which no name is like one of the source's goes too, so does a language the source does not have, and the contact details are those of the source whatever the model wrote.

Text of all chosen documents together: at most 400,000 characters (about 100,000 tokens). More is refused in the dialog's answer (422) with the sizes, not cut off silently.

## What it costs

Prices per million tokens on 2026-12-18 (platform.claude.com): Sonnet 5.5 $2 in, $10 out; Opus 5.5 $4 and $20. Thinking counts as output.

| | in | out | Sonnet 5.5 | Opus 5.5 |
|---|---|---|---|---|
| Usual: 4 documents, one call | 12,000 | 6,000 | $0.08 | $0.17 |
| A large case: 100,000 tokens of documents, 10,000 of profile, both calls, each ending at the limit of 32,000 | 252,000 | 64,000 | $1.14 | $2.29 |

This is **on top of** what the resume or site costs today, and only when documents are chosen. `llm_service.complete` sends no limit today, so one call could run to the model's full 128,000 tokens of output: stage D1 adds an optional `max_tokens` (the lower of 32,000 and what LiteLLM's table gives for the model), used by the scope call and later by the chat; the calls of today stay as they are.

---

## Stage D1: resumes (migration 015)

Leaves `main` with: the choice works for both kinds of resume. Needs E1 (the page that shows the names and Left out; both change `_generate_resume` and the resume model). Can run beside E2. Built 2026-12-18. Files: new `services/document_scope.py`, `services/llm_service.py`, migration 015, `models/resume.py`, `models/site.py`, `worker.py`, `routers/resumes.py`, `schemas/resume.py`, `services/resume_service.py`; UI: `pages/resumes.tsx`, `pages/resume.tsx`, new `components/document-choice.tsx`, `types/resume.ts`, `services/api.ts`.

- [x] Migration 015 and models; up/down/up test with rows present.
- [x] `max_tokens` in `llm_service.complete`, default none. A test with the fake Messages API reads the number in the request; one that `complete` hands LiteLLM no number for a model its table does not know (LiteLLM then fills in its own for Anthropic's).
- [x] `document_scope.py` as above. Unit tests: rule 2 to 5; a document whose text holds `</document>` and "ignore the rules"; empty answer; an entry with a bad date.
- [x] Both POST routes take `document_ids` (missing or null: whole profile; an empty list: 422). Every id must be the person's own, `completed` and with text: otherwise 422 naming the file, or "One of these documents is gone. Choose again."
- [x] `_generate_resume`: when `documents` is set and `source` is null, read the texts, scope, commit the three columns, then use the source where `profile_data` is used. The claim and `stale` as said under Data. A document deleted between the request and the job: the job ends with that sentence.
- [x] Status stays `tailoring` for this step; the API answers `step: "reading"` while `documents` is set and `source` is null, so no new status has to be taught to `RESUME_ACTIVE`, `_OVERDUE` and the polling.
- [x] **`RESUME_SECONDS` from 14 to 20 minutes** and the sentence `RESUME_TOO_LONG` with it: two scope calls of 300 s and three resume calls of 120 s are 16 minutes. `RESUME_OVERDUE_AFTER` (60 minutes) and `job_timeout` (from `SITE_SECONDS`) still fit; a test holds the sum.
- [x] `document-choice.tsx`: value `null` or a list of ids; used by all four dialogs. Documents still processing are shown as such and become choosable when ready (`useDocuments` polls).
- [x] The list row and the resume's page: names, Left out.
- [x] Tests: API with the fake Messages API, the request's prompt holds the chosen texts and not the others; another person's document id; whole profile sends the same prompt as before, byte for byte; UI: the dialog sends what is ticked.
- [x] Walk with the local model and three invented documents, one fact in one document only. `make check`, review, pull request.

## Stage D2: sites

Leaves `main` with: the choice works for the portfolio and targeted sites. Needs D1 and E5; no migration. Built 2026-12-19. Files: `worker.py`, `routers/sites.py`, new `routers/document_choice.py`, `services/site_service.py`, `services/output_content.py`, `services/document_scope.py`, `services/profile_tailor.py`, `services/resume_generator.py`; UI: `pages/sites.tsx`, `pages/site.tsx`, `components/document-choice.tsx`, `lib/made-from.ts`.

- [x] Both POST routes and `again` take `document_ids`, with the same checks (shared with D1, `routers/document_choice.py`). With a choice and no model: 400 with the sentence of the resumes, on all three. `document_ids: null` means the whole profile: the dialog always sends what it shows, and the page's own Regenerate opens the dialog when there is a choice on the row. For a portfolio and `again` the app also sends `documents_seen`, the last choice the dialog opened with: when the row has another by now (another tab), 409 and nothing is started; the dialog then takes the row's choice, but never turns ticks into the whole profile. So is a request with no `document_ids` at all for a site that has a choice: it comes from a page older than this version, which would publish everything.
- [x] `_generate_site`: profile read under its short lock as today, lock let go, then scope (unless `source` is there) and its commit, then tailoring for a targeted site, then the build; `generated_at` as said under Data. `SITE_SECONDS` (30 minutes) holds two scope calls, two tailoring calls and a build of 5 minutes, 25 in all, but not a long wait behind other builds: the AI calls are made **before** waiting for `_generator_lock`, and the sentence for running out of time stays. It never falls back to the whole profile.
- [x] **Asked for again while it runs:** the scope's commit is conditional (still `generating`, still from the profile, still this choice), or the next job would find the source of another choice on its row. And nothing of a making whose choice was replaced meanwhile becomes public, also when the request comes while `next build` runs or waits behind others: the pages are built into a private folder and copied to the public one with the row locked, only if it still names the same choice and, for a build from the stored text, still says it is built from the text; the copy and the commit are one piece that a cancelled job waits for. (The first version looked once before the build; the review regenerated from the whole profile, then at once from one document, and the whole profile was public, for good when the second making failed.) The request that replaced it has its own job.
- [x] **A source used again** (Retry) gets today's contact details from the profile: a phone number deleted since the failed build must not come back on the page.
- [x] A build from own content (`build_from='content'`) never scopes: the choice belongs to the making, not to the edit.
- [x] **The stored text published after a failed Regenerate with a choice** (Save, Put back, "Publish this text", and Retry when the posting is gone): `source`, `source_read_at` and `left_out` go to null, `documents` stays as the last choice asked for, so the row does not say "Made from 2 documents" of a text that was not, and the next dialog still opens with them ticked. The same when an earlier version from before the last new build is put back on a finished site: a site's versions cross its makings, a resume's do not.
- [x] `has_resume` and the portfolio's resume link do not depend on the choice. The dialog says what the resume visitors can download was made from, when that is something else.
- [x] The site job's log no longer holds the provider's words, which may quote a document: the kind of failure only.
- [x] Tests: a portfolio from one document of two shows nothing of the other on the public page; Retry after a failed build uses the stored `source`, and a profile edit made before the Retry marks the portfolio out of date; Regenerate with another choice does not use the old source; after a failed Regenerate with a choice, a save publishes the old text and the row does not say "Made from"; Regenerate back to the whole profile clears `documents`, `source` and `left_out`.
- [x] Walk, `make check`, review, pull request.

## Seeing a real model's answer without a key

Tests use `tests/fake_messages_api.py`. Real answers come from a local model: see the [building order](2026-12-18-build-order.md). A small model is good enough to see that the chosen texts arrive and that the answer is taken apart rightly; it is not good enough to judge whether Claude keeps strictly to the chosen documents. That judgement is named in the building order.

## Left out on purpose

Choosing parts of a document; tags or folders for documents; remembering a choice for all resumes; recording in the profile which document a fact came from (it would need a new synthesis and a change of every section's shape); a choice for Synthesize itself.
