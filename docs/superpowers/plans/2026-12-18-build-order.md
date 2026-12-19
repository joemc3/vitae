# Order of Building: Documents, Chat, Editing

One page for three plans: [editing on the page](2026-12-18-editing-on-the-page.md) (E1–E5), [choosing documents](2026-12-18-choosing-documents.md) (D1, D2), [refining by chat](2026-12-18-refining-by-chat.md) (C1, C2). Nine stages, each one sitting and one pull request, each leaving `main` working. Every merge of code deploys.

## The order

| Round | Stage | What a person has afterwards | Has to be merged first | Migration at deploy |
|---|---|---|---|---|
| 1 | **E1** a resume's own page; contents stored | Open on a resume shows it in the app | – | **014** (one new table; new columns on `resumes` and `sites`) |
| 2 | **E2** typing in a resume | click, change, save, new PDF | E1 | – |
| 2 | **D1** documents for a resume | "Only these documents" in both resume dialogs | E1 | **015** (new columns on `resumes` and `sites`) |
| 3 | **E3** the whole editor | add, move, remove, earlier versions | E2 | – |
| 3 | **E4** a site's own page | Open on a site; Make again | E2, D1 | – (but a new part in the image: `make check-image`) |
| 4 | **C1** chat beside a resume | the conversation, with Undo | D1, E3 | – |
| 4 | **E5** editing a site | click, change, save and publish | E3, E4 | – |
| 5 | **D2** documents for a site | the same choice for portfolio and targeted sites | D1, E5 | – |
| 5 | **C2** chat beside a site | the conversation beside a site | C1, E5 | – |

Resumes come first because they already have stored content and render in a second or two; the editor and the chat are proven there before the sites, whose view needs the new renderer.

**One after another** the order is E1, E2, D1, E3, C1, E4, E5, D2, C2: after the fifth stage everything works for resumes.

## Side by side

The two stages of rounds 2 to 5 can run in separate sessions, each in a checkout of its own. Where they touch the same file:

- **E2 and D1:** `worker.py` (E2 adds a job, D1 changes `_generate_resume`), `routers/resumes.py`, `pages/resume.tsx`, `types/resume.ts`, `services/api.ts`: different places.
- **E3 and E4:** `services/output_content.py` (E3 puts back, E4 keeps a version), `App.tsx`, `services/api.ts`. `worker.py` is E4's.
- **C1 and E5:** `components/page-editor/` (C1 adds the panel, E5 the description of a site), `services/api.ts`.
- **D2 and C2:** `routers/sites.py`, `pages/site.tsx`: different places.

The second to merge always brings `main` into its branch, runs `make check` again and repeats its walk. Two stages never both carry a migration.

Two dev stacks on one machine need different ports (`DEV_*_PORT` in `.env`) and different project names (the directory's name); the integration tests choose free ports themselves.

## What a merge does to the live server

- **014 (E1) and 015 (D1)** run by themselves as the new API starts. They add one table and nullable or defaulted columns; no existing row is rewritten and nothing is made again. The image before them still runs with them applied. Way back: `alembic downgrade 013` (or `014`) in the new image first, then the older image; what is lost is said in each plan.
- After **E1** older resumes can be opened at once, and sites keep their content. A site made before E1 was deployed has to be made once more before it can be opened or edited; the app says so, and its public page stays until then.
- **E4** changes the Dockerfile; the deploy runs the image check before it pushes.

## The decisions, settled on 2026-12-18

All as the plans recommended; the plans mark each as SETTLED and say what another answer would change.

| Decision | Settled | Built in |
|---|---|---|
| In the page itself, or a form beside it | in the page itself | E1 (the marks), E2, E3, E5 |
| What choosing documents means | only these: what none of them says is left out, and a list names it | D1 |
| Chat: at once, or a yes each time; how long it is kept | at once with Undo; kept in the browser tab, nothing stored or public until Save | C1 |
| Edits on the portfolio | stay on the portfolio; the profile keeps its text | E5 |
| A link already sent | keeps its address when the site is edited; public only after Save and publish | E5 |
| Documents for the portfolio too | yes | D2 |
| Regenerate and Make again | ask first, keep the old text as an earlier version, merge nothing | E4, E5 |
| Migrations 014 and 015 | go through without a dump | E1, D1 |
| One after another, or side by side | one after another: E1, E2, D1, E3, C1, E4, E5, D2, C2 | |

## Seeing a real model's answer without a key

Three ways, in the order to use them:

1. **Tests:** `src-api/tests/fake_messages_api.py`, a local server that speaks Anthropic's Messages API. LiteLLM's real reading of answers, errors and refusals is exercised; the answers are written by the test.
2. **Walks: a real, small model, on a machine without a key.** Tried on 2026-12-18: Ollama in a container, `qwen2.5:3b` (1.9 GB), about 13 tokens a second written and 40 read, on the processor alone. Settings offers no Ollama (its list and the API's `VALID_PROVIDERS` have the four services only), so the dev stack goes the app's Anthropic way instead: Ollama speaks the Messages API too, and LiteLLM takes its address from `ANTHROPIC_API_BASE`. Every screen then works as with a real key.

   ```bash
   # in .env, before `make up`:  ANTHROPIC_API_BASE=http://vitae-ollama:11434
   podman run -d --name vitae-ollama --network vitae_app-network \
     -v vitae-ollama-models:/root/.ollama \
     -e OLLAMA_CONTEXT_LENGTH=16384 -e OLLAMA_KEEP_ALIVE=60m docker.io/ollama/ollama:latest
   podman exec vitae-ollama ollama pull qwen2.5:3b     # once; the volume keeps it
   # sign in with the invented person, TOKEN from POST /api/auth/login, then:
   curl -X POST localhost:8000/api/settings/api-keys -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{"provider":"anthropic","api_key":"not-a-key"}'
   curl -X PUT localhost:8000/api/settings/api-keys/anthropic/model -H "Authorization: Bearer $TOKEN" \
     -H 'Content-Type: application/json' -d '{"model":"qwen2.5:3b"}'
   # at the end: podman rm -f vitae-ollama, then `make tidy`
   ```

   Do not open the model list in Settings with the invented key: that list is asked of Anthropic itself. Keep the invented documents short: a resume's call ends after 120 s, a small change in the profile takes 30 s, a synthesis of three short documents under two minutes. Run nothing heavy beside it. It shows that the right text goes out, that a real answer is taken apart, and how waiting looks. It does not show how well Claude writes or keeps to the rules: this model invented a job out of the posting.
3. **How good Claude's answers are** is judged with a real key, in the app itself, after the merge of D1 and of C1. No stage waits for it.

## Every stage

Re-read the stage against the code first and correct the plan in the same pull request. `make check` green; `make check-image` when the Dockerfile, a compose file or a dependency changed. One independent review of the branch. A walk on the dev stack with invented people, headless. `CLAUDE.md` brought up to date (endpoints, tables, rules). `make tidy`.
