# Deployment

Vitae deploys to a single VPS behind Pangolin/Traefik. A push to `main` that changes more than documents triggers a GitHub Actions workflow that builds two images, pushes them to GHCR, and SSHes into the VPS to restart the stack. This document covers the **one-time bootstrap** (manual) and the **steady-state operations** (everyday tasks once bootstrap is done).

## Architecture (one-page summary)

- **Containers** live under `/opt/vitae/` on the VPS.
- **Network:** all routable services attach to the existing `pangolin` Docker network. Pangolin's admin UI handles hostname → container routing. No host ports exposed.
- **Hostnames:**
  - `app.vitae.2524.cloud` — admin UI and API. Requests reach `vitae-ui`, whose nginx serves the interface and passes `/api/*` and `/health` on to `vitae-api` (see [Upload size limits](#upload-size-limits))
  - `vitae.2524.cloud` — public portfolio + targeted sites, served by `vitae-public-sites`
- **Images:** `ghcr.io/joemc3/vitae-api:latest` (used by both `vitae-api` and `vitae-worker`) and `ghcr.io/joemc3/vitae-ui:latest`. Public sites is stock `nginx:alpine`.
- **Secrets:** `/opt/vitae/.env` on the VPS, never in git.
- **Deploy trigger:** push to `main` → `.github/workflows/deploy.yml`. A push that changes only documents starts nothing; the list of what counts is `paths-ignore` in that file. See [Running a deploy by hand](#running-a-deploy-by-hand).

See `docs/superpowers/specs/2026-05-12-phase3e-b-deployment-design.md` for the full design.

## One-time bootstrap

Run these steps once, when you're ready for the first real deploy.

### 1. DNS

Point the two hostnames at the VPS / Pangolin edge:

- `vitae.2524.cloud` → VPS IP
- `app.vitae.2524.cloud` → VPS IP

Use whichever DNS provider hosts `2524.cloud`.

### 2. Create a `deploy` user on the VPS

SSH in as your normal user, then:

```bash
sudo useradd -m -s /bin/bash deploy
sudo mkdir -p /home/deploy/.ssh
sudo chown -R deploy:deploy /home/deploy
sudo usermod -aG docker deploy
```

Add a sudoers entry restricting `deploy` to exactly the operations the GHA workflow needs. As root:

```bash
sudo visudo -f /etc/sudoers.d/vitae-deploy
```

Contents:

```
deploy ALL=(root) NOPASSWD: /usr/bin/docker compose -f /opt/vitae/docker-compose.prod.yml *, /usr/bin/docker image prune -f
```

Two other server rules matter to this account. If the server's SSH configuration has an `AllowUsers` line, it must name `deploy` as well as the accounts already there (`sudo sshd -T | grep -i allowusers` shows whether there is one): add to it, never replace it, and do not create one where there is none (read [SSH access](#ssh-access-and-hardening) before changing it). And with password login turned off, the account is reachable by key only.

The account is not permanent: it can be removed from the server without any change on the GitHub side. If a deploy is refused, check that it still exists before you suspect the key (see [Troubleshooting](#deploy-job-fails-at-ssh-or-scp-permission-denied)).

### 3. Generate and install an SSH key for GitHub Actions

On your local machine:

```bash
ssh-keygen -t ed25519 -C "vitae-gha-deploy" -f ~/.ssh/vitae-deploy -N ""
```

Install the **public** key for `deploy` on the VPS. `deploy` is created without a password, and password login is normally turned off (see [SSH access](#ssh-access-and-hardening)), so `ssh-copy-id deploy@...` cannot work. Instead, log in as your normal user and write the file as root. Put the single line from `~/.ssh/vitae-deploy.pub` (on your local machine) in place of the placeholder:

```bash
echo '<the one line from vitae-deploy.pub>' | sudo tee -a /home/deploy/.ssh/authorized_keys > /dev/null
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 700 /home/deploy/.ssh
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

Check from your local machine, using only that key. You should see `ok`:

```bash
ssh -i ~/.ssh/vitae-deploy -o IdentitiesOnly=yes deploy@2524.cloud 'echo ok'
```

You'll add the **private** key (`~/.ssh/vitae-deploy`) to GitHub Actions secrets in step 11.

### 4. Create `/opt/vitae/`

On the VPS:

```bash
sudo mkdir -p /opt/vitae
sudo chown deploy:deploy /opt/vitae
```

Then, from your local machine, scp the initial files (the deploy workflow will keep them in sync from here on):

```bash
scp docker-compose.prod.yml deploy@2524.cloud:/opt/vitae/docker-compose.prod.yml
scp nginx/sites.conf deploy@2524.cloud:/opt/vitae/public-sites.conf
```

### 5. Generate `/opt/vitae/.env`

On the VPS, as the `deploy` user:

```bash
cd /opt/vitae
umask 077
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -base64 24 | tr -d '/+=' | head -c 32)
JWT_SECRET=$(openssl rand -base64 32)
SECRET_KEY=$(openssl rand -base64 32)
SITE_URL=https://vitae.2524.cloud
ADMIN_URL=https://app.vitae.2524.cloud
EOF
chmod 600 .env
```

**Keep a copy of `.env` somewhere safe** (password manager). If you ever lose it, the encrypted API keys in the database become unrecoverable (they're encrypted with `SECRET_KEY`).

### 6. Registry login (only if the packages are private)

**Skip this step if the packages are public.** Public packages pull anonymously, and then the deploy's `docker compose pull` needs no login. Packages that CI creates can start out private, though, so on a fresh setup check first, from any machine that is not logged in to ghcr.io (`docker logout ghcr.io` first):

```bash
docker pull ghcr.io/joemc3/vitae-ui:latest
```

If that is refused (an `unauthorized` or `denied` error), the VPS needs a login:

1. On GitHub, go to your account settings → Developer settings → Personal access tokens → Tokens (classic). Create a token with **`read:packages`** scope only. Copy it.
2. On the VPS, log in as the user the pulls run as. The workflow pulls through `sudo docker compose`, so that is root:

```bash
echo "<your-PAT>" | sudo docker login ghcr.io -u joemc3 --password-stdin
```

This writes the credentials to root's Docker config on the VPS. (Untested here, since the images are only pulled with a login when private. If a pull is still refused after this, check which user's Docker config the pull reads.) Credentials stored under `~deploy` are lost if the `deploy` account is ever recreated.

### 7. First boot

You need the images in GHCR before this works (the pull needs no login only if the packages are public; see step 6). [Run the workflow by hand](#running-a-deploy-by-hand) (an empty or documents-only commit starts no run) and let the `build-and-push` job complete. The `deploy` job will fail (no secrets yet, expected). Then on the VPS:

```bash
cd /opt/vitae
sudo docker compose -f docker-compose.prod.yml pull
sudo docker compose -f docker-compose.prod.yml up -d
sudo docker compose -f docker-compose.prod.yml logs -f vitae-api vitae-worker
```

Alembic runs migrations during API startup. Wait for `Application startup complete.` in the api logs. Ctrl-C to detach.

### 8. Register Pangolin resources

In Pangolin's admin UI, create two resources:

| Resource name        | Hostname                       | Path        | Target container     | Port |
|----------------------|--------------------------------|-------------|----------------------|------|
| `vitae-admin`        | `app.vitae.2524.cloud`         | `/`         | `vitae-ui`           | 80   |
| `vitae-public-sites` | `vitae.2524.cloud`             | `/`         | `vitae-public-sites` | 80   |

No separate resource for `/api/*` is needed: `vitae-ui`'s nginx (`src-ui/nginx.conf`) passes those requests to `vitae-api`, and applies the [upload size limit](#upload-size-limits) on the way.

Pangolin handles TLS via your existing cert setup.

### 9. Smoke checks

```bash
curl -fsS -i https://app.vitae.2524.cloud/api/health
# HTTP/2 200
# server: nginx/...            <- the request went through vitae-ui
# {"status":"ok","database":"connected"}
```

When the API cannot reach its database, the health address answers 503 with `{"status":"degraded","database":"disconnected"}`, within about three seconds. That fails the deploy's smoke check and, after three failed checks in a row, marks `vitae-api` as unhealthy. Nothing in the compose file restarts an unhealthy container; it turns healthy again by itself when the database answers.

Open `https://app.vitae.2524.cloud` in a browser — the admin UI loads.

After a deploy, opening the app runs the new version: `src-ui/nginx.conf` tells browsers not to keep the page. Two exceptions, both cured by a reload: a tab that was already open keeps running the old version, and a browser that last opened an address of the app before that rule was deployed (December 2026) can still open its old copy of that address.

The bare root `https://vitae.2524.cloud/` answers 403 (an earlier version of this document said 404), and that is expected, also after sites exist: the public-sites nginx has no index file at `/` and directory listing is off. Sites are served under `/{username}` (the portfolio's output path is the username), so once a portfolio site has been generated, check `https://vitae.2524.cloud/<username>`.

### 10. Create your account

On the VPS, as `deploy` (or any user with docker access):

```bash
cd /opt/vitae
make create-user EMAIL=joemc3@gmail.com
# When prompted, type and confirm your password.
```

Log in via the admin UI.

### 11. Add GitHub Actions secrets

In the GitHub repo → Settings → Secrets and variables → Actions, add:

| Name           | Value                                                                |
|----------------|----------------------------------------------------------------------|
| `VPS_HOST`     | `2524.cloud` (or the SSH endpoint of the VPS)                        |
| `VPS_USER`     | `deploy`                                                             |
| `VPS_SSH_KEY`  | contents of `~/.ssh/vitae-deploy` (the private key, full file)       |

[Run the workflow by hand](#running-a-deploy-by-hand) — the deploy job should succeed end-to-end. From here on, a push to `main` that changes more than documents deploys by itself.

## SSH access and hardening

- **SSH stays on public port 22.** This is the owner's decision (2026-12-07). The deploy workflow connects to plain port 22 from GitHub's runners, whose addresses change, so the port cannot be limited to a known source. Do not move the port or close it to the world as part of a deploy fix.
- **Keep it guarded instead:** key-only login, an `AllowUsers` list, no root login, a low `MaxAuthTries`, and fail2ban.
- **Before changing any SSH setting:** keep one logged-in session open the whole time, run `sudo sshd -t` and fix any error before reloading, reload (not restart), then confirm from a **new** connection that your key still logs in. Close the old session only after that.
- **Turn password login off with a drop-in file.** Put `PasswordAuthentication no` (and a one-line comment saying why) in `/etc/ssh/sshd_config.d/00-no-password-login.conf`. It sorts before `50-cloud-init.conf`, which on cloud images sets `PasswordAuthentication yes`; the first value read wins, so the drop-in keeps winning even if cloud-init rewrites the other file. Leave `50-cloud-init.conf` as it is. The first-value-wins rule holds when `sshd_config` includes `sshd_config.d/*.conf` before any `PasswordAuthentication` line (the Ubuntu default), so check with `sudo sshd -T | grep -i passwordauthentication`: it must print `no` before you close your old session.
- **To undo it** (this turns password login back on): delete that one file, then `sudo systemctl reload ssh`.
- **A new account needs a name in `AllowUsers`** where that line exists (edit it by the safe-change routine above). An account missing from it is refused even with a valid key, and the symptom is the same as a missing account.

## Steady-state operations

All commands run on the VPS unless noted.

### Running a deploy by hand

From your local machine:

```bash
gh workflow run deploy.yml --ref main
```

Or on GitHub: Actions → **Deploy** → **Run workflow**, with `main` as the branch. A manual run builds and deploys whatever `main` holds, whichever files changed.

A documents-only push starts no run, so it also does not retry an earlier deploy that failed. Run the workflow by hand, or re-run the failed run if no newer run has succeeded since (re-running an older one puts that older commit back).

### Upload size limits

The admin app sends each document in its own request. Two limits apply to it:

| Limit | Value | Set in | What refusal looks like |
|---|---|---|---|
| Whole request | 11 MB | `client_max_body_size` in `src-ui/nginx.conf` | `413` with an HTML page ending `nginx/...` |
| One document | 10 MB | `MAX_UPLOAD_SIZE_MB` read by `vitae-api` (default 10) | `413` naming the file size and the maximum |

Profile photos have their own limit of 5 MB, fixed in the code. `GET /api/config` reports the accepted document types and the per-document limit.

To raise the document limit, change both: `client_max_body_size` (leave about 1 MB above the file limit for the request framing), and add `MAX_UPLOAD_SIZE_MB` to the `vitae-api` environment in `docker-compose.prod.yml`. Putting it only in `/opt/vitae/.env` does nothing, because the compose file does not pass it on.

### The model table in the image

The API and the worker download nothing when they start. LiteLLM's table of models (each model's output limit among it) is taken when the image is built, so it is as new as the last build. A Claude model released after that is asked for at most 4096 tokens of output, and a long answer such as profile synthesis is cut off. To take a newer table, [run a deploy by hand](#running-a-deploy-by-hand). The build fails if the table cannot be downloaded or is unusable.

Before the image is pushed, the deploy workflow starts it with no network (`src-api/docker/check_image.sh`). If that fails, the run stops with the registry and the server unchanged.

```bash
sudo docker exec vitae-api head -n 4 /app/model-table.json   # where and when it was taken
```

### Read logs

```bash
make logs                   # tail all services
sudo docker compose -f /opt/vitae/docker-compose.prod.yml logs -f vitae-api
```

### Shell into a container

```bash
make shell                  # shells into vitae-api
sudo docker compose -f /opt/vitae/docker-compose.prod.yml exec vitae-worker /bin/bash
```

### Manually run migrations

Migrations run on API startup, but you can re-run idempotently:

```bash
make migrate
```

To see, read only, that a migration was applied (the health check does not show it):

```bash
sudo docker logs vitae-api 2>&1 | grep -i "migrations applied\|Migration failed"
sudo docker exec vitae-postgres psql -U vitae vitae -c "SELECT version_num FROM alembic_version;"
```

The log line `Database migrations applied successfully` is written at each API start; `Migration failed:` followed by the reason means it was not, and the API keeps running on the old schema. `alembic_version` holds the revision the database is at (`013` once `sites.tailored` exists; `012` brought `profile_versions`).

**Take a backup of the database before a deploy that migrates.** A merge to `main` that adds a file under `src-api/migrations/versions/` migrates the production database as the new API starts. Make just the database dump, and copy the file off the VPS:

```bash
sudo docker compose -f /opt/vitae/docker-compose.prod.yml exec -T vitae-postgres pg_dump -U vitae vitae | gzip > ~/vitae-before-deploy-$(date +%Y%m%d-%H%M%S).sql.gz
ls -l ~/vitae-before-deploy-*.sql.gz     # the newest must be more than a few kilobytes, not 0 or 20 bytes
gunzip -c <that file> | head -5          # should start with "-- PostgreSQL database dump"
```

The uploads half of `make backup` does not work at the moment (it runs `docker compose run ... alpine`, and the production compose file has no service of that name), and it still ends with "Done."; only its database dump is made.

### Create a new user

```bash
make create-user EMAIL=newperson@example.com
```

### Manual backup

```bash
make backup
# Writes ./backups/vitae-<timestamp>.sql.gz and ./backups/vitae-<timestamp>.uploads.tar.gz
```

Copy the resulting files off the VPS to wherever you keep backups. Automated remote backups are tracked in `docs/future-work.md`.

### Restart the stack

```bash
sudo docker compose -f /opt/vitae/docker-compose.prod.yml restart
# or specific service:
sudo docker compose -f /opt/vitae/docker-compose.prod.yml restart vitae-api
```

### Rolling back

Each deploy run tags both images twice: `:latest` (moving) and `:sha-<short>` (immutable). To roll back to a previous commit's images:

1. Find the SHA of the working commit among the successful **Deploy** runs: on the Actions page, or from your local machine with the command below. Don't take it from `git log`, because a commit that started no run has no image.

```bash
gh run list --workflow deploy.yml --status success --json headSha,createdAt,displayTitle \
  --jq '.[] | "\(.headSha[0:7])  \(.createdAt)  \(.displayTitle)"'
```

2. On the VPS:

```bash
SHA=abc1234   # short SHA of the target commit
for img in vitae-api vitae-ui; do
    sudo docker pull ghcr.io/joemc3/$img:sha-$SHA
    sudo docker tag ghcr.io/joemc3/$img:sha-$SHA ghcr.io/joemc3/$img:latest
done
sudo docker compose -f /opt/vitae/docker-compose.prod.yml up -d
```

An image built before the model table moved into the build still downloads packages and the table when it starts.

The next deploy will overwrite `:latest` again — so do `git revert` if you want the rollback to persist past the next deploy.

### Updating the compose file

Edit `docker-compose.prod.yml` in the repo, commit, push to `main`. The deploy job `scp`s the new file to `/opt/vitae/` before pulling images and restarting.

For an out-of-band tweak: edit `/opt/vitae/docker-compose.prod.yml` directly on the VPS and run `sudo docker compose -f docker-compose.prod.yml up -d`. The next deploy will overwrite your edit — sync it back to the repo first if you want it to stick.

### Updating the public sites' nginx configuration

`nginx/sites.conf` is copied to `/opt/vitae/public-sites.conf` on every deploy, but `docker compose up -d` leaves an unchanged `vitae-public-sites` container running, which keeps the old file. So the deploy first tries the new file with `nginx -t` in a container of its own, stops there if it is bad, and restarts `vitae-public-sites` after `up -d`. By hand: `sudo docker compose -f /opt/vitae/docker-compose.prod.yml run --rm --no-deps -T vitae-public-sites nginx -t`, then `... restart vitae-public-sites`. After a deploy that stopped there, the bad file is still on the server and the next restart of that container would read it, so put a good one in place soon.

What the file decides: every page, redirect and error is sent with `Cache-Control: no-store`, so a browser never shows a site that has been regenerated or deleted from its own copy; only the generated files under `/_next/static/` (their names change with their content) are kept for a year. `/resumes/` answers 404: the PDFs of the resumes are stored there for the app's own use. The portfolio's download link goes to `<portfolio>/resume.pdf`, a copy the worker makes.

### Updating the `.env` file

`.env` is **not** synced from the repo. Edit it on the VPS directly, then:

```bash
cd /opt/vitae
sudo docker compose -f docker-compose.prod.yml up -d
# Compose detects the env change and recreates the affected containers.
```

## Troubleshooting

### Deploy job fails at SSH or scp: Permission denied

**Check that the `deploy` account exists before you touch any key or secret.** On 2026-12-07 a refused deploy turned out to be a missing account, not a key. The server cannot tell "no such user" from "wrong key", so both give the same refusal. In the job log that reads `Permission denied (publickey,password)` (`Permission denied (publickey)` once password login is off); in the server's auth log it reads `Invalid user deploy`, then `Too many authentication failures`. (A different failure, a key that fails to load at the `ssh-agent` step with `error in libcrypto`, most likely means the pasted `VPS_SSH_KEY` is malformed; no connection was tried.)

Log in as your normal user and run:

```bash
getent passwd deploy        # empty output = the account is gone
id deploy
ls -ld /opt/vitae
```

If the account is there with `docker` among its groups, `/opt/vitae` is owned by `deploy`, and `sudo ssh-keygen -lf /home/deploy/.ssh/authorized_keys` (the folder is readable by root only) prints the same fingerprint as `ssh-keygen -lf ~/.ssh/vitae-deploy.pub` on your local machine, look at the key and secrets next (`VPS_SSH_KEY`, `VPS_HOST`, `VPS_USER`; GitHub cannot show a secret again, so set it again from `~/.ssh/vitae-deploy` if in doubt).

If the account is gone, make it again, as root through your normal user:

```bash
sudo useradd -m -s /bin/bash deploy
sudo usermod -aG docker deploy
sudo install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
echo '<the one line from vitae-deploy.pub>' | sudo tee -a /home/deploy/.ssh/authorized_keys > /dev/null
sudo chown deploy:deploy /home/deploy/.ssh/authorized_keys
sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

- **User id:** let `useradd` choose. If `ls -ld /opt/vitae` then shows another owner, run `sudo chown deploy:deploy /opt/vitae`.
- **Check, and leave alone if right:** the sudoers file from step 2 and the `AllowUsers` line, with `sudo cat /etc/sudoers.d/vitae-deploy` and `sudo sshd -T | grep -i allowusers`.
- **The key is the same one:** the public half in `authorized_keys` must be the one that matches the private key in the `VPS_SSH_KEY` secret. No new key is needed.
- **Test, then re-run the failed job:** the `ssh -i ~/.ssh/vitae-deploy -o IdentitiesOnly=yes deploy@2524.cloud 'echo ok'` command from step 3 should print `ok`. Then re-run the failed deploy job on GitHub.

### Other problems

**`/api/health` returns 503 with `"database":"disconnected"`** — the API is running and cannot reach its database. Check `docker ps` for `vitae-postgres`, and the logs of both (`docker logs vitae-api` has a line saying why each check failed). If the database was down while the API started, the migrations did not run: once it is back, restart `vitae-api`.

**`/api/health` returns 502** — something between you and the API can't reach the next hop: Pangolin to `vitae-ui`, or `vitae-ui`'s nginx to `vitae-api`. Check that both containers are healthy (`docker ps`) and on the `pangolin` network (`docker inspect vitae-ui vitae-api | grep -A5 Networks`). nginx looks up `vitae-api`'s address when it starts, so if the API container was recreated and `vitae-ui` was not, restart `vitae-ui`.

**Alembic migration fails on startup** — read the api logs. Most common cause: a hand-edited migration file that doesn't apply cleanly. Roll back to the previous image while you fix forward.

**GHA deploy job hangs on smoke check** — the deploy succeeded but the health check is failing. Either the API is still warming up (it takes ~20s on a cold cache), it cannot reach its database (503, above) or Pangolin needs reconfiguring. Check logs.

**`/api/auth/register` returns 403** — that's correct. `REGISTRATION_ENABLED=false` is the production default. Create accounts with `make create-user`.

**Worker not picking up jobs** — ARQ consumes from the same Redis the API enqueues to; if the API was started without redis being healthy, jobs queue but the worker might be in a broken state. `docker compose restart vitae-worker` usually fixes it.
