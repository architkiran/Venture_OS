# Running Venture OS somewhere other than a laptop

Requires Node 22.13 or newer. No build step, no native modules, one process, one SQLite file.

## Docker

```sh
printf 'VENTURE_OS_FOUNDER_TOKEN=%s\n' "$(openssl rand -base64 32 | tr -d '=+/' | cut -c1-40)" > .env
docker compose up -d --build
```

The container listens on 127.0.0.1:4600 and keeps everything in the `venture-os-data` volume: the database, uploaded files and backups. The filesystem is read-only apart from that volume. Sign in with the token from `.env`.

Setting `VENTURE_OS_FOUNDER_TOKEN` is what stops the founder token being a one-time print you can lose.

## systemd

`deploy/venture-os.service` runs it from `/opt/venture-os` as an unprivileged user with data in `/var/lib/venture-os`. Put the founder token in `/etc/venture-os.env`, readable by root only.

```sh
sudo useradd --system --home /var/lib/venture-os --shell /usr/sbin/nologin venture-os
sudo mkdir -p /opt/venture-os /var/lib/venture-os && sudo chown venture-os: /var/lib/venture-os
sudo cp -r src public package.json package-lock.json /opt/venture-os/
sudo npm --prefix /opt/venture-os ci --omit=dev
sudo install -m 0600 /dev/stdin /etc/venture-os.env <<< "VENTURE_OS_FOUNDER_TOKEN=$(openssl rand -base64 32)"
sudo cp deploy/venture-os.service /etc/systemd/system/ && sudo systemctl enable --now venture-os
```

## TLS

The server binds to localhost and speaks plain HTTP on purpose. Put a terminator in front of it. `deploy/caddy/Caddyfile` is the shortest route, because Caddy gets and renews the certificate itself. `deploy/nginx.conf` is the equivalent if you already run nginx.

Set `NODE_ENV=production` once TLS is in front, which adds the `Secure` flag to the session cookie.

## What to back up

Three things, and the first is not enough on its own.

1. `venture-os.db` and its `-wal` and `-shm` siblings. The database.
2. The files directory. Uploaded files live on disk, not in the database, and the JSON export deliberately carries only their checksums.
3. The backups directory, if you want the JSON copies too.

A backup is written automatically every 24 hours while the server runs, to `VENTURE_OS_BACKUPS`, and the last 14 are kept. That is a copy on the same machine. Copy the whole data directory somewhere else on a schedule, or losing the machine loses everything.

## Encryption at rest

This is not built in. `node:sqlite` has no SQLCipher, so the database file is plain. Encrypt the volume instead: LUKS on Linux, an encrypted EBS volume on AWS, FileVault on a Mac. That protects the database, the uploaded files and the backups together, which application-level encryption of one table would not.

## Environment

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `4600` | Port to listen on. |
| `HOST` | `127.0.0.1` | Interface. `0.0.0.0` in a container. |
| `VENTURE_OS_DB` | `venture-os.db` | Database path. |
| `VENTURE_OS_FILES` | `./data/files` | Where uploads are written. |
| `VENTURE_OS_BACKUPS` | `./data/backups` | Where automatic backups are written. |
| `VENTURE_OS_BACKUP_HOURS` | `24` | Hours between automatic backups. `0` turns them off. |
| `VENTURE_OS_MAX_UPLOAD_BYTES` | `26214400` | Upload size cap. Keep the proxy's limit at or above this. |
| `VENTURE_OS_FOUNDER_TOKEN` | generated once | The founder's sign-in token. Set it. |
| `VENTURE_OS_FOUNDER_EMAIL` | `founder@local` | Founder identity. |
| `VENTURE_OS_LOG` | on | `off` silences the per-request JSON log. |
| `NODE_ENV` | | `production` adds `Secure` to the session cookie. |

## Health and monitoring

`GET /api/health` needs no authentication and reports whether the database answers and the audit chain verifies. The Docker healthcheck uses it.

`GET /api/ops/metrics` is founder-only: uptime, memory, task counts, failed tasks and tool errors over 24 hours, pending approvals, stored bytes.

One JSON line per request goes to standard output, with method, route, status, duration and user id. No bodies, no tokens, no query strings. Point whatever you use at the process output.
