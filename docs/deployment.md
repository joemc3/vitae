# Deployment

Vitae deploys to a single VPS behind Pangolin/Traefik. Every push to `main` triggers a GitHub Actions workflow that builds two images, pushes them to GHCR, and SSHes into the VPS to restart the stack. This document covers the **one-time bootstrap** (manual) and the **steady-state operations** (everyday tasks once bootstrap is done).

## Architecture (one-page summary)

- **Containers** live under `/opt/vitae/` on the VPS.
- **Network:** all routable services attach to the existing `pangolin` Docker network. Pangolin's admin UI handles hostname → container routing. No host ports exposed.
- **Hostnames:**
  - `app.vitae.2524.cloud` — admin UI (`/`) + API (`/api/*`), both via `vitae-ui` and `vitae-api`
  - `vitae.2524.cloud` — public portfolio + targeted sites, served by `vitae-public-sites`
- **Images:** `ghcr.io/joemc3/vitae-api:latest` (used by both `vitae-api` and `vitae-worker`) and `ghcr.io/joemc3/vitae-ui:latest`. Public sites is stock `nginx:alpine`.
- **Secrets:** `/opt/vitae/.env` on the VPS, never in git.
- **Deploy trigger:** push to `main` → `.github/workflows/deploy.yml`.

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

Two other server rules matter to this account. If the server's SSH configuration has an `AllowUsers` line, it must name `deploy` too: add to it, never replace it, and do not create one where there is none (on `2524.cloud` it reads `AllowUsers joemc3 deploy`, as of 2026-12-07; read [SSH access](#ssh-access-and-hardening) before changing it). And on `2524.cloud` password login is off (as of 2026-12-07), so the account is reachable by key only.

The account is not permanent: it can be removed from the server without any change on the GitHub side. If a deploy is refused, check that it still exists before you suspect the key (see [Troubleshooting](#deploy-job-fails-at-ssh-or-scp-permission-denied)).

### 3. Generate and install an SSH key for GitHub Actions

On your local machine:

```bash
ssh-keygen -t ed25519 -C "vitae-gha-deploy" -f ~/.ssh/vitae-deploy -N ""
```

Install the **public** key for `deploy` on the VPS. `deploy` is created without a password, and on `2524.cloud` the server refuses password login (as of 2026-12-07), so `ssh-copy-id deploy@...` cannot work. Instead, log in as your normal user and write the file as root. Put the single line from `~/.ssh/vitae-deploy.pub` (on your local machine) in place of the placeholder:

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

You'll add the **private** key (`~/.ssh/vitae-deploy`) to GitHub Actions secrets in step 8.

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

**Skip this step if the packages are public.** `ghcr.io/joemc3/vitae-api` and `ghcr.io/joemc3/vitae-ui` pulled anonymously on 2026-12-07 (both answered HTTP 200 to an unauthenticated manifest request), and the VPS held no registry login at that time, so the deploy's `docker compose pull` needed none. Packages that CI creates can start out private, though, so on a fresh setup check first, from any machine that is not logged in to ghcr.io (`docker logout ghcr.io` first):

```bash
docker pull ghcr.io/joemc3/vitae-ui:latest
```

If that is refused, do this step.

A refused pull shows an `unauthorized` or `denied` error. The VPS then needs a login:

1. On GitHub, go to your account settings → Developer settings → Personal access tokens → Tokens (classic). Create a token with **`read:packages`** scope only. Copy it.
2. On the VPS, log in as the user the pulls run as. The workflow pulls through `sudo docker compose`, so that is root:

```bash
echo "<your-PAT>" | sudo docker login ghcr.io -u joemc3 --password-stdin
```

This writes the credentials to root's Docker config on the VPS. (Not tested as of 2026-12-07: the images were public, so no login was in use. If a pull is still refused after this, check which user's Docker config the pull reads.) Credentials stored under `~deploy` are lost if the `deploy` account is ever recreated.

### 7. First boot

You need the images in GHCR before this works (the pull needs no login only if the packages are public; see step 6). Push a commit to `main` (any commit — even a no-op) and let the `build-and-push` job complete. The `deploy` job will fail (no secrets yet, expected). Then on the VPS:

```bash
cd /opt/vitae
sudo docker compose -f docker-compose.prod.yml pull
sudo docker compose -f docker-compose.prod.yml up -d
sudo docker compose -f docker-compose.prod.yml logs -f vitae-api vitae-worker
```

Alembic runs migrations during API startup. Wait for `Application startup complete.` in the api logs. Ctrl-C to detach.

### 8. Register Pangolin resources

In Pangolin's admin UI, create three resources:

| Resource name        | Hostname                       | Path        | Target container     | Port |
|----------------------|--------------------------------|-------------|----------------------|------|
| `vitae-admin`        | `app.vitae.2524.cloud`         | `/`         | `vitae-ui`           | 80   |
| `vitae-api`          | `app.vitae.2524.cloud`         | `/api/*`    | `vitae-api`          | 8000 |
| `vitae-public-sites` | `vitae.2524.cloud`             | `/`         | `vitae-public-sites` | 80   |

Pangolin handles TLS via your existing cert setup. (If your Pangolin version doesn't support multi-target routes on a single resource, create the api route as a sibling resource on the same hostname with a higher priority.)

### 9. Smoke checks

```bash
curl -fsS https://app.vitae.2524.cloud/api/health
# {"status":"healthy",...}
```

Open `https://app.vitae.2524.cloud` in a browser — the admin UI loads.

The bare root `https://vitae.2524.cloud/` answers 403 (as of 2026-12-07; an earlier version of this document said 404), and that is expected, also after sites exist: the public-sites nginx has no index file at `/` and directory listing is off. Sites are served under `/{username}` (the portfolio's output path is the username), so once a portfolio site has been generated, check `https://vitae.2524.cloud/<username>`.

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

Push any commit to `main` — the deploy job should succeed end-to-end. From here on, push-to-main is the deploy mechanism.

## SSH access and hardening

How the deploy reaches the server, and what guards it. All of this is as of 2026-12-07; it was checked on the server then and is not visible from the repository.

- **SSH stays on public port 22.** This is a decision (Joe, 2026-12-07: "leave it on 22"). The deploy workflow connects to plain port 22 from GitHub's runners, whose addresses change (two attempts on 2026-12-07, as seen in the server's log, came from different addresses), so it cannot be limited to a known source. Do not move the port or close it to the world as part of a deploy fix.
- **What guards it:** key-only login (password login is off on `2524.cloud`, below), `AllowUsers joemc3 deploy`, `PermitRootLogin no`, `MaxAuthTries 3`, and fail2ban (0 banned and 0 failed at the check). The firewall (ufw) allows 22 from anywhere.
- **Password login is off.** The file `/etc/ssh/sshd_config.d/00-no-password-login.conf` holds `PasswordAuthentication no` and a one-line comment. It sorts before `50-cloud-init.conf`, which sets `PasswordAuthentication yes`; the first value read wins, so the new file wins even if cloud-init rewrites the other one. `50-cloud-init.conf` was left as it was.
- **To undo it** (this turns password login back on): delete that one file, then `sudo systemctl reload ssh`.
- **Before changing any SSH setting:** keep one logged-in session open the whole time, run `sudo sshd -t` and fix any error before reloading, reload (not restart), then confirm from a **new** connection that your key still logs in. Close the old session only after that.
- **A new account needs a name in `AllowUsers`.** An account missing from that line is refused even with a valid key, and the symptom is the same as a missing account.

## Steady-state operations

All commands run on the VPS unless noted.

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

Each push tags two images: `:latest` (moving) and `:sha-<short>` (immutable). To roll back to a previous commit's images:

1. Find the SHA of the working commit (look at `git log` or the GHA run page).
2. On the VPS:

```bash
SHA=abc1234   # short SHA of the target commit
for img in vitae-api vitae-ui; do
    sudo docker pull ghcr.io/joemc3/$img:sha-$SHA
    sudo docker tag ghcr.io/joemc3/$img:sha-$SHA ghcr.io/joemc3/$img:latest
done
sudo docker compose -f /opt/vitae/docker-compose.prod.yml up -d
```

The next push to `main` will overwrite `:latest` again — so do `git revert` if you want the rollback to persist past the next deploy.

### Updating the compose file

Edit `docker-compose.prod.yml` in the repo, commit, push to `main`. The deploy job `scp`s the new file to `/opt/vitae/` before pulling images and restarting.

For an out-of-band tweak: edit `/opt/vitae/docker-compose.prod.yml` directly on the VPS and run `sudo docker compose -f docker-compose.prod.yml up -d`. The next deploy will overwrite your edit — sync it back to the repo first if you want it to stick.

### Updating the `.env` file

`.env` is **not** synced from the repo. Edit it on the VPS directly, then:

```bash
cd /opt/vitae
sudo docker compose -f docker-compose.prod.yml up -d
# Compose detects the env change and recreates the affected containers.
```

## Troubleshooting

### Deploy job fails at SSH or scp: Permission denied

**Check that the `deploy` account exists before you touch any key or secret.** This is what happened on 2026-12-07: the deploy was refused, the `VPS_SSH_KEY` secret was re-pasted twice with no effect, and the cause was that the `deploy` user had been deleted from the server (the account files were last rewritten on 2026-09-03, and the last `deploy` login before that was in May). The server cannot tell "no such user" from "wrong key", so both give the same refusal. In the job log that reads `Permission denied (publickey,password)` (with password login off now, `Permission denied (publickey)`); in the server's auth log it reads `Invalid user deploy`, then `Too many authentication failures`. (A different failure, a key that fails to load at the `ssh-agent` step with `error in libcrypto`, most likely means the pasted `VPS_SSH_KEY` is malformed; no connection was tried.)

Log in as your normal user (`joemc3` on `2524.cloud`) and run:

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

- **User id:** let `useradd` choose. On 2026-12-07 the next free id was 1002, and `/opt/vitae` was still owned by that number, so the new account owned it again with no `chown`. If `ls -ld /opt/vitae` shows another owner, run `sudo chown deploy:deploy /opt/vitae`.
- **Leave alone:** `/etc/sudoers.d/vitae-deploy` and `AllowUsers` were still correct on 2026-12-07 (see step 2); check them with `sudo cat /etc/sudoers.d/vitae-deploy` and `sudo sshd -T | grep -i allowusers`.
- **The key is the same one:** the public half in `authorized_keys` must be the one that matches the private key in the `VPS_SSH_KEY` secret. No new key is needed.
- **Test, then re-run the failed job:** the `ssh -i ~/.ssh/vitae-deploy -o IdentitiesOnly=yes deploy@2524.cloud 'echo ok'` command from step 3 should print `ok`. Then re-run the failed deploy job on GitHub.

Who removed the account in September is not known; the server logs on hand began 2026-11-15.

### Other problems

**`/api/health` returns 502** — Pangolin can't reach `vitae-api`. Check that the container is healthy (`docker ps`), and that it's on the `pangolin` network (`docker inspect vitae-api | grep -A5 Networks`).

**Alembic migration fails on startup** — read the api logs. Most common cause: a hand-edited migration file that doesn't apply cleanly. Roll back to the previous image while you fix forward.

**GHA deploy job hangs on smoke check** — the deploy succeeded but the health check is failing. Either the API is still warming up (it takes ~20s on a cold cache) or Pangolin needs reconfiguring. Check logs.

**`/api/auth/register` returns 403** — that's correct. `REGISTRATION_ENABLED=false` is the production default. Create accounts with `make create-user`.

**Worker not picking up jobs** — ARQ consumes from the same Redis the API enqueues to; if the API was started without redis being healthy, jobs queue but the worker might be in a broken state. `docker compose restart vitae-worker` usually fixes it.
