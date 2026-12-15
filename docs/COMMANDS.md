# Command cheat sheet

Copy-paste commands for running rePlan day to day. Each block says where it runs:

- **PC** = Windows PowerShell (or Windows Terminal) on your PC.
- **VPS** = the server, after you have signed in with `ssh` (the prompt shows
  `anahem@…:~$`).
- **iPhone** = taps in the app.

The full background is in [`deploy/WORKFLOW.md`](../deploy/WORKFLOW.md) (the day-to-day loop)
and [`deploy/SETUP.md`](../deploy/SETUP.md) (server setup and troubleshooting). No secrets
belong in this file or in any command you paste to Claude.

## Quick reference

| I want to…                     | Where | Command                                                             |
| ------------------------------ | ----- | ------------------------------------------------------------------- |
| Sign in to the server          | PC    | `ssh anahem@100.127.2.46`                                           |
| Deploy what's merged on main   | PC    | `ssh -t anahem@100.127.2.46 /srv/tracker/scripts/deploy.sh`         |
| Check what's running           | PC    | `ssh -t anahem@100.127.2.46 /srv/tracker/scripts/deploy.sh --check` |
| Pull a docs-only change        | VPS   | `cd /srv/tracker && git pull --ff-only`                             |
| See the app's recent logs      | VPS   | `cd /srv/tracker && docker compose logs --tail 100 app`             |
| Restart the app                | VPS   | `cd /srv/tracker && docker compose restart app`                     |
| Update the PC copy of the code | PC    | GitHub Desktop: **Fetch origin**, then **Pull origin**              |
| Leave the server               | VPS   | `exit`                                                              |
| Leave Claude Code              | both  | `/exit`                                                             |

## 1. Sign in to the server (SSH)

Tailscale must be on, on the PC (system tray icon → Connected).

**PC:**

```powershell
ssh anahem@100.127.2.46
```

`100.127.2.46` is the server's Tailscale address. With MagicDNS on, `ssh anahem@tracker` works
too. Sign-in uses the PC's SSH key (no password). To leave the server, type `exit`.

Optional shortcut, so `ssh tracker` is enough: put this in `C:\Users\<you>\.ssh\config`
(create the file if it isn't there):

```text
Host tracker
  HostName 100.127.2.46
  User anahem
```

If `ssh` says **"Connection timed out"**: Tailscale is off on the PC, or the server is down.
Turn Tailscale on and try again.

## 2. The code on the PC (git)

The PC clone is `G:\Claude Code\rePlan`. Changes reach the server only through GitHub, so the
PC copy is for reading the code and running Claude Code, not for deploying.

**GitHub Desktop (easiest):**

- **Get the latest:** Current repository = rePlan → **Fetch origin** → **Pull origin**. Do
  this before starting any work on the PC.
- **Make a change yourself:** **Current branch → New branch** first (never commit straight to
  `main`), change the files, **Commit**, **Publish branch**, **Create Pull Request**.

**PowerShell** (needs Git for Windows; if `git` is "not recognized", use GitHub Desktop
instead):

```powershell
# Get the latest main
cd "G:\Claude Code\rePlan"
git checkout main
git pull

# What's changed on the PC, and which commit am I on?
git status
git log --oneline -5

# A fresh copy, if the folder is ever lost
git clone https://github.com/Anahem/rePlan.git "G:\Claude Code\rePlan"
```

## 3. Deploy and check the version

**After merging a PR on GitHub** (the green CI check first), from the **PC**:

```powershell
ssh -t anahem@100.127.2.46 /srv/tracker/scripts/deploy.sh
```

It pulls `main`, builds, snapshots the database, restarts and checks health. It ends with
either:

- `deploy ok` plus a row for `PROGRESS.md` → paste the row to Claude in the project so the
  deployment is logged; or
- `DEPLOY FAILED: <reason>` → the old app is usually still running. Paste the whole output to
  Claude (see [Troubleshooting](#6-troubleshooting)).

Running it again when nothing changed is safe: it says `already up to date`.

**Docs-only change** (only `.md` files changed, nothing to rebuild), on the **VPS**:

```sh
cd /srv/tracker && git pull --ff-only
```

**Check what's running**, from the **PC**:

```powershell
ssh -t anahem@100.127.2.46 /srv/tracker/scripts/deploy.sh --check
```

or on the **VPS**:

```sh
cd /srv/tracker
git log --oneline -1                          # the commit the server has pulled
curl -s http://127.0.0.1:8080/api/health      # "version" = the commit actually running
docker compose ps                             # STATUS should say "Up … (healthy)"
```

The health answer looks like `{"status":"ok","db":"ok","version":"09062a8",…}`. If `version`
differs from `git log`, the latest pull hasn't been deployed yet: run the deploy script.

The same health check works in Safari on the phone or the PC (Tailscale on):
`https://tracker.<your-tailnet>.ts.net/api/health`.

## 4. Logs and restart (VPS)

Run these from `/srv/tracker` (`cd /srv/tracker` first):

```sh
docker compose ps                         # is the app up and healthy?
docker compose logs --tail 100 app        # the last 100 lines of the app's log
docker compose logs -f app                # follow the log live; Ctrl+C to stop following
docker compose restart app                # restart the app (same code, same settings)
docker compose up -d                      # after editing .env: recreates the app with the new settings
tail -80 logs/deploy.log                  # what the last deploys printed
df -h /                                   # disk space
```

- `restart` does **not** pick up `.env` changes; `docker compose up -d` does.
- Never use `sudo docker …`. It breaks the next deploy (see troubleshooting below).
- Never edit code in `/srv/tracker`. Only `.env`, `data/` and `logs/` belong to the server;
  the deploy script refuses to run while tracked files there are changed.

## 5. iPhone: get the new version

The app is a PWA, so the phone may keep showing the old version for a moment after a deploy.

1. Swipe rePlan away in the app switcher, then open it again from the Home Screen. A new
   version loads on the next open.
2. Still old? Repeat step 1 once more: the first open downloads the update, the next one
   shows it.
3. Still old after a minute? Check the server is on the new commit (section 3,
   `/api/health`). If it is, open the app once more with good signal and Tailscale on.

Avoid deleting the Home Screen app to "clear the cache": it also wipes any logs that haven't
synced yet, signs you out and turns notifications off. If you ever must, open the app first
and check no log on Today says "not synced", then re-add it from Safari (Share → Add to
Home Screen), sign in with your passkey and turn notifications back on in Settings.

## 6. Troubleshooting

| What you see                                             | What to do                                                                                                     |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `ssh: … Connection timed out`                            | Turn Tailscale on (PC); check the server is up in your VPS provider's panel                                    |
| `Permission denied (publickey)`                          | You're on a PC or user without your key; use the PC that has the `my-pc` key, user `anahem`                    |
| `DEPLOY FAILED: …`                                       | Old app still runs. Paste the output to Claude. More detail: `tail -80 /srv/tracker/logs/deploy.log` (VPS)     |
| Deploy says `permission denied` under `~/.docker`        | VPS: `sudo chown -R anahem:anahem /home/anahem/.docker`, then deploy again                                     |
| Deploy: `files tracked by git were edited` / `not main`  | Something changed on the server. Paste `cd /srv/tracker && git status` to Claude before changing anything      |
| `can't reach Docker` / `permission denied … docker.sock` | Sign in as `anahem` (who is in the `docker` group); `exit` and sign in again                                   |
| App won't start                                          | VPS: `docker compose logs --tail 100 app`; config errors name the setting in `.env`                            |
| Phone shows the old version                              | Section 5                                                                                                      |
| Address won't load on the phone                          | Tailscale on, on the phone? VPS: `tailscale serve status`                                                      |
| No notifications                                         | Open from the Home Screen, not Safari; iPhone Settings → Notifications → rePlan; More → Settings → send a test |
| Lost the passkey                                         | Sign-in screen → **Use a recovery code**, then add a new passkey                                               |
| Disk filling up                                          | VPS: `docker system prune` (removes old images); `du -sh /srv/tracker/data/*`                                  |

To roll back a bad deploy, follow [`SETUP.md` → Updates → If a deploy fails](../deploy/SETUP.md#updates)
(ask Claude first; it needs the old commit the script printed).

## 7. Claude Code

**On the PC** (PowerShell):

```powershell
cd "G:\Claude Code\rePlan"
claude                 # start a new session in this folder
claude --continue      # pick up the last session in this folder
claude --resume        # choose an older session from a list
```

Inside a session: `/exit` (or Ctrl+C twice) to leave.

**On the VPS** (after `ssh`):

```sh
cd /srv/tracker
claude --continue      # or just `claude` for a new session
```

A session on the server can read the code, logs and status but **can't push** (the server's
GitHub key is read-only) and must not edit code there. Anything it changes goes to a cloud
thread in the project as a patch, which opens the PR.

Usually the simplest route: ask in the rePlan project on claude.ai. A thread opens the PR and
keeps the docs up to date; you merge on GitHub and deploy with section 3.

## 8. Import into the app (iPhone)

Both imports are in the app, not on the command line: **More → Import**.

**Library CSV** (skincare products):

1. Prepare the file with [`docs/import/skincare-products-guide.md`](import/skincare-products-guide.md).
2. More → Import → **Library CSV** tab → choose the file (or paste its text) → **Preview**.
3. Each row shows as **new**, **exists** or **error**. **Confirm** adds only the new rows; fix
   error rows in the file and import it again.

**Block JSON** (a whole skincare block):

1. More → Import → **Block JSON** tab → choose the `.json` file (or paste it) → **Preview**.
2. Fix any errors it lists in the file and preview again. For each name it can't match, choose
   **Map to existing** (pick the library item; the name is saved as an alias, so next time it
   matches) or **Create new**.
3. **Import as draft**, then open the block under **Blocks** to check it and activate it.
   **Reject the whole import** saves nothing.

**One-off: the deploy that removes workout and diet** (migration `0006`, deletes data). Before
it, copy the database to the PC; after it, delete the leftover photo files. Full steps:
[`SETUP.md`](../deploy/SETUP.md) → Updates → "The workout and diet removal".

```sh
cd /srv/tracker && docker compose exec -T app node dist/cli/backup.js /data/backups/before-overhaul.db   # VPS, before
```

```powershell
scp anahem@tracker:/srv/tracker/data/backups/before-overhaul.db .   # PC, before
```

```sh
cd /srv/tracker && docker compose exec app node dist/cli/prune-photos.js --dry-run   # VPS, after; then again without --dry-run
```

## 9. Not set up yet

These are paused for now; nothing to run until you pick them up again:

- **Backups** to off-server storage and their cron jobs: [`SETUP.md`](../deploy/SETUP.md)
  steps 14 and 15. Until then the only copies of the data are the pre-deploy snapshots in
  `/srv/tracker/data/backups/` on the server itself.
- **Removing the passwordless sudo rule**: [`SETUP.md`](../deploy/SETUP.md) step 18.
