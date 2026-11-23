# Server setup and operations

How to put rePlan on the OVHcloud VPS-1 (London, Ubuntu LTS), reach it only over
Tailscale, and keep it backed up and watched (SPEC §10). Follow the steps in order. Each
one says what you should see before going on.

Placeholders used below:

| Placeholder   | What it is                                                                    |
| ------------- | ----------------------------------------------------------------------------- |
| `<public-ip>` | The VPS's IPv4 address from the OVHcloud control panel                        |
| `<tailnet>`   | Your tailnet's DNS name, such as `tail1234`: Tailscale admin console → DNS    |
| `you`         | Your login on the server. OVHcloud's Ubuntu images come with `ubuntu`; use it |

The address of the app will be `https://tracker.<tailnet>.ts.net`.

## What you need

- The VPS, ordered with Ubuntu 24.04 LTS and your SSH public key added.
- A Tailscale account (free plan), with the Tailscale app on your laptop and iPhone.
- A password manager for the secrets this guide creates.
- An Anthropic Console account with an API key, for Replan.
- A free [healthchecks.io](https://healthchecks.io) account, for uptime alerts.
- Somewhere off the server for backups: an S3-compatible bucket (OVHcloud Object Storage,
  Backblaze B2, Cloudflare R2) or your PC over Tailscale.

Time: about an hour the first time.

## 1. Sign in and lock down SSH

From your laptop:

```sh
ssh ubuntu@<public-ip>
```

On the server, update it and set the time zone, since the nightly backup runs at 03:30
server time:

```sh
sudo apt update && sudo apt -y full-upgrade
sudo timedatectl set-timezone Europe/London
```

The `ubuntu` user already has sudo and your SSH key. If you would rather have your own
name, create it now (`sudo adduser you && sudo usermod -aG sudo you`), copy
`~/.ssh/authorized_keys` to it, and use it from here on. **Note:** the app's container runs
as uid 1000, which is `ubuntu`. With another user, a few commands below need `sudo`; they
say so.

Turn off password and root logins:

```sh
sudo tee /etc/ssh/sshd_config.d/99-tracker.conf >/dev/null <<'EOF'
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
EOF
sudo sshd -t && sudo systemctl reload ssh
```

**Check:** in a **second** terminal, `ssh ubuntu@<public-ip>` still works. Keep the first
session open until it does.

## 2. Tailscale

```sh
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up --ssh --hostname=tracker
```

Open the link it prints and sign in. Then, in the
[Tailscale admin console](https://login.tailscale.com/admin):

1. **Machines:** the machine is called `tracker`. Use a neutral name like this one, because
   certificate names show up in public certificate-transparency logs. Open its menu and
   choose **Disable key expiry**, so the server doesn't drop off the tailnet after 180 days.
2. **DNS:** turn on **MagicDNS**, then under **HTTPS Certificates** choose **Enable HTTPS**.
   Note your tailnet name (`<tailnet>.ts.net`).

**Check:** from your laptop with Tailscale on, `ssh ubuntu@tracker` works.

## 3. Firewall: Tailscale only

```sh
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow in on tailscale0
sudo ufw enable
sudo ufw status verbose
```

**Check:** from your laptop, `ssh ubuntu@tracker` still works, and `ssh ubuntu@<public-ip>`
now times out. Public port 22 is closed from here on. If you get locked out, use the KVM
console in the OVHcloud control panel and run `sudo ufw disable`.

Docker can open ports past ufw, but the app publishes its port on `127.0.0.1` only
(`deploy/docker-compose.yml`), so nothing reaches it from outside.

## 4. Security updates

```sh
sudo apt -y install unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades   # answer Yes
```

## 5. Docker

```sh
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker "$USER"
exit
```

Sign in again (`ssh ubuntu@tracker`), so the group change applies.

**Check:** `docker run --rm hello-world` prints "Hello from Docker!".

## 6. Get the code

The repository is private, so give the server a read-only deploy key:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/tracker_deploy -N '' -C 'tracker deploy key'
cat ~/.ssh/tracker_deploy.pub
```

On GitHub, go to **Anahem/rePlan → Settings → Deploy keys → Add deploy key**, paste the key
and leave **Allow write access** off. Then:

```sh
cat >> ~/.ssh/config <<'EOF'
Host github.com
  IdentityFile ~/.ssh/tracker_deploy
  IdentitiesOnly yes
EOF
sudo mkdir -p /srv/tracker && sudo chown "$USER": /srv/tracker
git clone git@github.com:Anahem/rePlan.git /srv/tracker
cd /srv/tracker
mkdir -p data logs
sudo chown 1000:1000 data
```

## 7. Configure `.env`

```sh
cp .env.example .env
chmod 600 .env
openssl rand -hex 64       # copy the output for SESSION_SECRET
nano .env
```

Fill in:

| Variable             | Value                                                                                |
| -------------------- | ------------------------------------------------------------------------------------ |
| `ORIGIN`             | `https://tracker.<tailnet>.ts.net`                                                   |
| `RP_ID`              | `tracker.<tailnet>.ts.net`                                                           |
| `SESSION_SECRET`     | the `openssl` output                                                                 |
| `ANTHROPIC_API_KEY`  | from the [Anthropic Console](https://console.anthropic.com) → API keys (see step 11) |
| `AI_MONTHLY_CAP_GBP` | `5`, or your own cap                                                                 |
| `DEFAULT_TZ`         | `Europe/London`                                                                      |
| `HEALTHCHECK_URL`    | leave empty for now (step 13)                                                        |
| `BACKUP_REMOTE`      | leave empty for now (step 14)                                                        |

Leave `AI_MODEL` and the price overrides empty. Never commit `.env` or paste it anywhere.
Save `SESSION_SECRET` and the API key in your password manager.

## 8. Start the app

```sh
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
docker compose ps
curl -s http://127.0.0.1:8080/api/health
```

The first build takes a few minutes. Migrations run on start.

**Check:** `docker compose ps` shows `app` as `healthy`, and the health call prints
`{"status":"ok","db":"ok",…}`. If not, `docker compose logs app` says why. A missing
`ORIGIN` or a short `SESSION_SECRET` stops it on purpose.

## 9. Publish it on the tailnet

```sh
sudo tailscale serve --bg --https=443 http://127.0.0.1:8080
tailscale serve status
```

Use `serve`, never `funnel`, which would put the app on the public internet.

**Check:** on your laptop, with Tailscale on, `https://tracker.<tailnet>.ts.net/api/health`
answers. The first request can take a few seconds while the certificate is issued.

## 10. First sign-in on the iPhone

1. Install **Tailscale** from the App Store and sign in with the same account. In the
   Tailscale app, open **Settings → VPN On Demand** and turn it on, so the phone connects
   by itself.
2. On the server, get the one-time setup token:
   ```sh
   docker compose logs app | grep "setup token"
   ```
3. In **Safari** on the iPhone, open `https://tracker.<tailnet>.ts.net/setup`, enter the
   token, and create the passkey with Face ID.
4. The app shows **10 recovery codes** once. Save them in your password manager. Each one
   signs in once if the passkey is ever lost.
5. Tap **Share → Add to Home Screen**, then open rePlan from the Home Screen from now on.
   Notifications only work in the Home Screen app.

**Check:** the Home Screen app opens on Today, signed in.

## 11. Replan's AI key and spending limit

If you skipped the key in step 7, add `ANTHROPIC_API_KEY` to `.env` now, then:

```sh
docker compose up -d --force-recreate app
```

In the Anthropic Console, set a monthly spend limit under **Settings → Limits** as well. The
app has its own cap (`AI_MONTHLY_CAP_GBP`), and the Console limit is the backstop.

**Check:** More → Settings → Replan no longer says "not set up".

## 12. Seed the exercise library (once)

```sh
docker compose exec app node dist/cli/seed-exercises.js
```

It downloads the pinned free-exercise-db file and checks its SHA-256. It is safe to run
again, and it never overwrites your edits.

**Check:** it prints "Seeded 876 exercises: 876 new, …", and More → Library lists them.

## 13. Uptime and disk alerts

1. On healthchecks.io, create a check named `tracker`: **Period 5 minutes, Grace 10
   minutes**. Add your email under **Integrations**. Copy its ping URL into
   `HEALTHCHECK_URL` in `.env`.
2. Optional: a second check, `tracker backup`, with **Period 1 day, Grace 2 hours**. Put its
   URL in `BACKUP_HEALTHCHECK_URL`; otherwise the backup pings the first check.
3. Try it: `scripts/monitor.sh`. The check turns green on healthchecks.io.

`monitor.sh` checks `/api/health` and the disk. When the app is down or the disk is over
80%, it sends a `/fail` ping, which emails at once. If the server is off or cron stops,
the missed ping emails after the grace time.

## 14. Backups

The nightly backup takes a consistent SQLite snapshot, gzips it, and copies it, together
with any new photos, to an **encrypted** rclone remote. It keeps 14 daily and 8 weekly
copies.

Install rclone:

```sh
sudo -v && curl -fsSL https://rclone.org/install.sh | sudo bash
```

Create the storage remote with `rclone config`. Pick one:

- **Object storage (recommended).** Choose **n** (new remote), name it `tracker-store`,
  type `s3`, and enter the provider, access key and endpoint from OVHcloud Object
  Storage, Backblaze B2 or Cloudflare R2. Create a bucket for it, such as
  `tracker-backups`.
- **Your PC over Tailscale.** Run an SSH server on the PC. Choose **n**, name it
  `tracker-store`, type `sftp`, host = the PC's Tailscale name, and use an SSH key.

Then wrap it in encryption. In `rclone config`, choose **n** again:

- name `tracker-crypt`, type `crypt`
- remote `tracker-store:tracker-backups` (bucket and folder; for SFTP a path like
  `tracker-store:/home/you/tracker-backups`)
- filename encryption `standard`, directory name encryption `true`
- let rclone **generate** both passwords, and save them in your password manager

**Without these two passwords the backups cannot be read.** Also save a copy of
`~/.config/rclone/rclone.conf` in the password manager.

Set `BACKUP_REMOTE=tracker-crypt:` in `.env`, then run a backup and a restore test:

```sh
scripts/backup.sh
scripts/restore.sh
```

**Check:** the backup ends with `backup ok`. The restore test prints the integrity check
(`"integrity": ["ok"]`) and table counts, and ends with `restore test passed`.

## 15. Cron jobs

```sh
crontab deploy/crontab.example
crontab -l
```

This runs `monitor.sh` every 5 minutes, `backup.sh` at 03:30, and a restore test at 04:30
on the 1st of each month. Logs go to `/srv/tracker/logs/`. If you cloned somewhere other
than `/srv/tracker`, edit the paths first.

## 16. Notifications

In the Home Screen app, go to **More → Settings → Notifications → Turn on notifications**,
allow them, then tap **Send a test**. Set the reminder times on the same screen. A
reminder only arrives when something is still to log.

## 17. Final checks

**Outside access (acceptance test 18).** On the iPhone, turn Tailscale off and Wi-Fi off,
then open the address in Safari. It must fail to load. From any machine not on the tailnet:

```sh
curl -m 5 http://<public-ip>:8080/   # must time out
curl -m 5 https://<public-ip>/       # must time out
ssh -o ConnectTimeout=5 ubuntu@<public-ip>   # must time out
```

**Real-iPhone test (M9).** In the Home Screen app, go through this list and note anything odd:

1. Today: log a workout set, a skincare step and a meal. Swap an item. Skip a slot on
   purpose.
2. Turn on Aeroplane Mode, log something, turn it off. It syncs once, without duplicates.
3. Journal: add a photo from the camera. It uploads, and the timeline shows it.
4. Replan: press it with a change pending, then accept or reject the proposal.
5. Analysis: the charts show and respond to taps. Export: the ZIP downloads and opens in
   Excel on the laptop.
6. Notifications: a test arrives with the phone locked.
7. Lock and reopen the app the next day: you are still signed in, and Face ID works after
   signing out.

Send the results back to Claude, so they go in `PROGRESS.md`.

## Updates

```sh
cd /srv/tracker
git pull
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
docker compose ps
```

Migrations run on start. Every deployment is logged in `PROGRESS.md` → Deployments (date,
commit, changes, migrations, result). Tell Claude the commit and the result.

## Restoring for real

If the database is lost or damaged:

```sh
scripts/restore.sh --list                            # see what there is
scripts/restore.sh --apply                           # latest daily, or name a file
sudo rclone --config "$HOME/.config/rclone/rclone.conf" copy tracker-crypt:photos data/photos
sudo chown -R 1000:1000 data/photos
```

`--apply` checks the copy first, then asks you to type `restore`. It stops the app, keeps
the current file as `data/tracker.db.before-restore-<time>`, puts the backup in place, and
starts the app again. On a new server, do steps 1 to 9 and 14 first.

## Troubleshooting

| Symptom                             | Look at                                                                          |
| ----------------------------------- | -------------------------------------------------------------------------------- |
| App won't start                     | `docker compose logs app`: config errors name the variable                       |
| Passkey fails with "invalid domain" | `ORIGIN` and `RP_ID` must match the address in Safari exactly                    |
| Address doesn't load on the phone   | Tailscale on? `tailscale serve status` on the server                             |
| No notifications                    | Home Screen app, not Safari; iPhone Settings → Notifications → rePlan; send test |
| healthchecks.io says down           | `tail /srv/tracker/logs/monitor.log`                                             |
| Backup failed email                 | `tail -50 /srv/tracker/logs/backup.log`                                          |
| Disk filling up                     | `docker system prune` (old images); `du -sh data/*`                              |
| Lost the passkey                    | Sign-in screen → **Use a recovery code**, then create a new passkey              |
| Lost every passkey and code         | Ask Claude: it needs a one-off server command, and your data stays               |
