# Day-to-day workflow: PC, GitHub and the server

How a change gets from an idea to the iPhone. Every command in one place, marked PC or server:
[`docs/COMMANDS.md`](../docs/COMMANDS.md).

Three places hold the code, and only one of them is where changes are made final:

| Place                  | Where                                      | What it is for                                                              |
| ---------------------- | ------------------------------------------ | --------------------------------------------------------------------------- |
| **GitHub** (`main`)    | `github.com/Anahem/rePlan`                 | The single source of truth. Every change arrives here through a PR.         |
| **PC clone**           | `G:\Claude Code\rePlan`, in GitHub Desktop | Reading the code and docs, local Claude Code sessions, the SSH deploy.      |
| **Server (VPS) clone** | `/srv/tracker`, user `anahem`, over SSH    | Runs the app. Only pulls from GitHub; never commits (read-only deploy key). |

```text
 Claude Code (cloud thread or on the PC)
        │  branch + pull request, CI runs (~1 min)
        ▼
 GitHub main  ◄── you merge the PR (github.com or the GitHub app)
        │                                   │
        │ GitHub Desktop: Fetch → Pull      │ scripts/deploy.sh: git pull --ff-only
        ▼                                   ▼
 PC clone (G:\Claude Code\rePlan)     Server /srv/tracker → Docker → https://tracker.<tailnet>.ts.net
```

## 1. Make a change

- **Usually:** ask Claude in the project. A cloud thread works on a `claude/…` branch,
  opens a PR and keeps `PROGRESS.md`, `DECISIONS.md` and the other docs up to date in the
  same PR (SPEC "Working rules").
- **From the PC:** in GitHub Desktop, **Current branch → New branch** first (never commit
  straight to `main`), make the change (by hand or with Claude Code in
  `G:\Claude Code\rePlan`), add the `PROGRESS.md` change-log entry, **Commit**, **Publish
  branch**, then **Create Pull Request**.
- Never edit files in `/srv/tracker` on the server: the deploy script refuses to run while
  tracked files there are changed. Only `.env`, `data/` and `logs/` (which git ignores)
  belong to the server.

## 2. Merge

Open the PR on GitHub, wait for the green CI check, and **Merge**. `main` is now the new
version; nothing has changed on the server yet.

## 3. Deploy

From the PC, in Windows Terminal or PowerShell (Windows' built-in SSH client):

```powershell
ssh -t anahem@tracker /srv/tracker/scripts/deploy.sh
```

Optional shortcut: add this to `C:\Users\<you>\.ssh\config` (create the file if needed):

```text
Host tracker
  HostName tracker
  User anahem
```

Then `ssh -t tracker /srv/tracker/scripts/deploy.sh` is enough. `HostName tracker` works
while Tailscale is on; put the server's public IP there to deploy without Tailscale (public
SSH is key-only, DECISIONS.md #89).

The script ends with `deploy ok` and a row for `PROGRESS.md` → Deployments, or with
`DEPLOY FAILED: <reason>`. Paste either one to Claude in the project, so the deployment is
logged. What it does, and what to do when it fails, is in [`SETUP.md` → Updates](SETUP.md#updates).
Run `docker` without `sudo` on the server: `sudo docker` leaves root-owned files in
`~/.docker` that break the next build ([`SETUP.md` → Troubleshooting](SETUP.md#troubleshooting)).

## 4. Update the PC clone

In GitHub Desktop: **Fetch origin**, then **Pull origin**. Do this before starting any
local work, so you never build on an old `main`. (The PC clone isn't needed to deploy;
the server pulls from GitHub itself.)

## 5. Check on the phone

Open rePlan from the Home Screen. A new version is picked up when the app is next opened
(close it from the app switcher and open it again if it still shows the old one).

## Work that has to happen on the server

Some jobs need the server itself: `.env` changes, backups, restores, sudo, cron. Claude
can't reach the server from the project, so it writes these as copy-paste commands for your
SSH session (as in `SETUP.md`). Send back what they print, and Claude records the result in
`PROGRESS.md`. A Claude Code session started on the server can't push either: anything it
changes in the repo goes to a cloud thread as a patch, which opens the PR.

## Where things are written down

| File                 | What                                                                  |
| -------------------- | --------------------------------------------------------------------- |
| `SPEC.md`            | The build spec; changes only with your approval                       |
| `PROGRESS.md`        | Current status, questions for you, every change and every deployment  |
| `DECISIONS.md`       | Numbered choices the spec didn't make, or changed with your approval  |
| `CLAUDE.md`          | Short guide for Claude Code: commands, layout, conventions            |
| `deploy/SETUP.md`    | Server setup, backups, cron, sudo, deploys, restores, troubleshooting |
| `deploy/WORKFLOW.md` | This page                                                             |
| `docs/COMMANDS.md`   | Copy-paste command cheat sheet (SSH, git, deploy, logs, Claude Code)  |
