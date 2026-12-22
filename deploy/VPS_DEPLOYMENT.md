# CampusCare Lost & Found — University VPS Deployment Runbook

Production runbook for a **single Ubuntu 22.04/24.04 LTS VPS** (Debian 12 works with the equivalent MongoDB `debian` APT repo and `www-data` user):

| Layer | VPS implementation |
| --- | --- |
| Reverse proxy + SPA | Nginx on `:80` (ACME + 301) and `:443` (TLS/HTTP2), serving `/opt/campuscare/client/dist` |
| API | Node.js **22 LTS** (`/usr/bin/node`), systemd `campuscare-api.service`, loopback `127.0.0.1:5000` |
| Database | Local **MongoDB 8.0** (or 7.0) single-node replica set **`rs0`** on `127.0.0.1:27017` — or MongoDB Atlas |
| Uploads | Cloudinary (recommended) or `STORAGE_DRIVER=local` in `/var/lib/campuscare/uploads` (Nginx exposes only public `items/` photos) |
| Backups | `campuscare-backup.timer` daily at 02:30 → `/var/backups/campuscare/YYYY-MM-DD/`, 14-day retention, optional rsync off-site |
| Logs | Dedicated Nginx logs in `/var/log/campuscare/` + logrotate; journald capped at 500 MB / 14 days |

**Repository layout on the VPS:** `/opt/campuscare` (git clone) with built `server/dist` and `client/dist`.

## 0. Set deployment variables (every shell session)

```bash
export DOMAIN="campuscare.example.edu.eg"                 # TODO: real FQDN with A/AAAA -> VPS public IP
export CERTBOT_EMAIL="it-admin@example.edu.eg"            # TODO: real operations email
export REPO_URL="https://github.com/Mazen721/Lost-Found-System.git"
```

Prerequisites: SSH access with `sudo`, DNS for `${DOMAIN}` pointing at the VPS, and inbound TCP `22`, `80`, `443` open at the university/cloud firewall. Every command below is run as your sudo-capable admin user.

---

## 1. Server preparation

### 1.1 Base packages, timezone, Node.js 22 LTS

```bash
sudo apt-get update && sudo apt-get upgrade -y
sudo apt-get install -y ca-certificates curl gnupg git ufw nginx rsync build-essential python3 openssl

# Optional: makes the 02:30 backup timer run in Cairo local time.
sudo timedatectl set-timezone Africa/Cairo

# Node.js 22 LTS via NodeSource (system-wide /usr/bin/node, required by systemd).
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v                 # expect v22.x.x
command -v node         # expect /usr/bin/node
npm -v

# Developer machines pin the same major via the repo-root .nvmrc ("22").
```

### 1.2 Swap (at least 2 GB)

```bash
if ! swapon --show | grep -q .; then
  sudo fallocate -l 2G /swapfile
  sudo chmod 600 /swapfile
  sudo mkswap /swapfile
  sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
  echo 'vm.swappiness=10' | sudo tee /etc/sysctl.d/99-campuscare-swap.conf
  sudo sysctl --system
fi
free -h && swapon --show
```

### 1.3 Firewall — ONLY 22, 80, 443

Never open `5000` (Node API) or `27017` (MongoDB). Nginx reaches the API over loopback, and MongoDB binds to `127.0.0.1` only.

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw --force enable
sudo ufw status verbose
```

> If SSH runs on a non-standard port, allow that port instead of `22/tcp` before enabling UFW.

### 1.4 Service account and directories

```bash
sudo useradd --system --user-group --home-dir /var/lib/campuscare --create-home --shell /usr/sbin/nologin campuscare 2>/dev/null || true
id campuscare

sudo install -d -o campuscare -g campuscare -m 0750 /var/lib/campuscare/uploads
sudo install -d -m 0700 /var/backups/campuscare
sudo install -d -o root -g adm -m 0750 /var/log/campuscare
sudo install -d -m 0755 /var/www/certbot
```

---

## 2. MongoDB — local single-node replica set `rs0` (or Atlas)

CampusCare uses Mongoose transactions, which require a replica set. A local single-node `rs0` gives you transactions without Atlas.

> **Using MongoDB Atlas instead?** Skip steps 2.1–2.4, create an Atlas database user with `readWrite` on `campuscare`, allowlist the VPS public IP in Atlas, and in Step 3 use your SRV URI for `MONGODB_URI` (for example `mongodb+srv://campuscare_app:PASSWORD@cluster.example.mongodb.net/campuscare?retryWrites=true&w=majority`). Continue at Step 3.

### 2.1 Install MongoDB 8.0 (7.0 works too — replace `8.0` with `7.0` in both lines)

```bash
curl -fsSL https://pgp.mongodb.com/server-8.0.asc | \
  sudo gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor --yes
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu $(lsb_release -cs)/mongodb-org/8.0 multiverse" | \
  sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list
sudo apt-get update
sudo apt-get install -y mongodb-org mongodb-mongosh
mongod --version && mongosh --version && mongodump --version
```

### 2.2 Keyfile (internal replica-set authentication)

```bash
sudo openssl rand -base64 756 | tr -d '\n' | sudo tee /etc/mongodb-keyfile >/dev/null
sudo chown mongodb:mongodb /etc/mongodb-keyfile
sudo chmod 400 /etc/mongodb-keyfile
```

### 2.3 Hardened `/etc/mongod.conf` — loopback only, `rs0`, auth enabled

```bash
sudo cp /etc/mongod.conf /etc/mongod.conf.bak 2>/dev/null || true
sudo tee /etc/mongod.conf >/dev/null <<'EOF'
storage:
  dbPath: /var/lib/mongodb
  # Optional for a 2 GB VPS: cap WiredTiger cache, e.g. cacheSizeGB: 0.5
  # wiredTiger:
  #   engineConfig:
  #     cacheSizeGB: 0.5
systemLog:
  destination: file
  logAppend: true
  path: /var/log/mongodb/mongod.log
net:
  port: 27017
  bindIp: 127.0.0.1        # NEVER bind 0.0.0.0
replication:
  replSetName: rs0         # single-node replica set so transactions work
security:
  keyFile: /etc/mongodb-keyfile
  authorization: enabled
processManagement:
  timeZoneInfo: /usr/share/zoneinfo
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now mongod
sudo systemctl status mongod --no-pager
```

If `mongod` fails, inspect `sudo journalctl -u mongod -n 50 --no-pager` and `/var/log/mongodb/mongod.log` (usually keyfile ownership/permissions).

### 2.4 Initiate `rs0` and create users

The localhost exception allows initiating the replica set and creating the first user before any credentials exist.

```bash
mongosh --quiet --port 27017 --eval '
rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "127.0.0.1:27017" }] });
for (let i = 0; i < 30 && !db.hello().isWritablePrimary; i++) sleep(500);
if (!db.hello().isWritablePrimary) throw new Error("rs0 did not elect a primary");
print("Replica set rs0 is PRIMARY");
'
```

```bash
ADMIN_DB_PASS="$(openssl rand -hex 24)"
APP_DB_PASS="$(openssl rand -hex 24)"
printf '\nSave these in your password manager:\n  campuscare_admin (Mongo admin): %s\n  campuscare_app   (app DB user):  %s\n\n' "$ADMIN_DB_PASS" "$APP_DB_PASS"

mongosh --quiet --port 27017 <<EOF
const adminPass = '${ADMIN_DB_PASS}';
const appPass = '${APP_DB_PASS}';
const adminDb = db.getSiblingDB('admin');
adminDb.createUser({
  user: 'campuscare_admin',
  pwd: adminPass,
  roles: [{ role: 'root', db: 'admin' }]
});
adminDb.auth('campuscare_admin', adminPass);
db.getSiblingDB('campuscare').createUser({
  user: 'campuscare_app',
  pwd: appPass,
  roles: [{ role: 'readWrite', db: 'campuscare' }]
});
print('Users created: campuscare_admin (root), campuscare_app (readWrite on campuscare)');
quit();
EOF

# Verify the exact application connection string works and sees rs0.
mongosh "mongodb://campuscare_app:${APP_DB_PASS}@127.0.0.1:27017/campuscare?replicaSet=rs0&authSource=campuscare" --quiet --eval '
printjson({ ok: db.runCommand({ ping: 1 }).ok, replicaSet: db.hello().setName, primary: db.hello().isWritablePrimary });
'

unset ADMIN_DB_PASS APP_DB_PASS
```

---

## 3. Build and deploy the application

### 3.1 Clone the repository

```bash
sudo install -d -o "$USER" -g "$(id -gn)" -m 0755 /opt/campuscare
git clone "$REPO_URL" /opt/campuscare
cd /opt/campuscare
git rev-parse --short HEAD
```

### 3.2 Install dependencies and build client + server

`MONGOMS_DISABLE_POSTINSTALL=1` prevents `mongodb-memory-server` (a dev/test dependency) from downloading a MongoDB binary on the VPS. Vite compiles `VITE_API_URL` and `VITE_DEMO_MODE` into the SPA bundle at build time.

```bash
cd /opt/campuscare
cat .nvmrc                              # 22
node -v                                 # v22.x (matches .nvmrc)

MONGOMS_DISABLE_POSTINSTALL=1 npm ci
VITE_API_URL=/api/v1 VITE_DEMO_MODE=false npm run build -w client
npm run build -w server
npm prune --omit=dev

ls -l server/dist/server.js server/dist/seed/seed.js client/dist/index.html
```

If `client/.env` exists on the server, remove it (`rm -f client/.env`) so it cannot override the production build values above.

### 3.3 Lock down code ownership and create `server/.env`

```bash
sudo chown -R root:root /opt/campuscare
sudo chmod -R go-w /opt/campuscare
sudo chmod 755 /opt/campuscare /opt/campuscare/client
sudo chmod -R a+rX /opt/campuscare/client/dist

sudo tee /opt/campuscare/server/.env >/dev/null <<'EOF'
# CampusCare Lost & Found — production API environment (server/.env)
NODE_ENV=production
PORT=5000
HOST=127.0.0.1
TRUST_PROXY=1

# Local single-node replica set rs0 (or replace with your MongoDB Atlas SRV URI)
MONGODB_URI=mongodb://campuscare_app:REPLACE_WITH_APP_DB_PASSWORD@127.0.0.1:27017/campuscare?replicaSet=rs0&authSource=campuscare&w=majority&retryWrites=true

JWT_SECRET=REPLACE_WITH_OUTPUT_OF_openssl_rand_hex_48
JWT_EXPIRES_IN=1d
CLIENT_URL=https://campuscare.example.edu.eg

# Uploads: fill all three Cloudinary values with STORAGE_DRIVER=cloudinary
# (recommended), OR set STORAGE_DRIVER=local (requires absolute UPLOAD_DIR and
# PUBLIC_API_URL; also enable the optional Nginx block + directory perms below).
STORAGE_DRIVER=cloudinary
UPLOAD_DIR=/var/lib/campuscare/uploads
PUBLIC_API_URL=https://campuscare.example.edu.eg
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=

# Optional AI features (leave empty to use the built-in fallback)
GEMINI_API_KEY=
GEMINI_MODEL=gemini-2.5-flash

# Never enable demo login in production. The API refuses to boot with
# DEMO_MODE=true in production unless ALLOW_DEMO_MODE_IN_PRODUCTION=true —
# that opt-in exists ONLY for the Vercel showcase/trial and must never be
# set on this VPS.
DEMO_MODE=false
ALLOW_DEMO_MODE_IN_PRODUCTION=false
EOF

JWT_SECRET="$(openssl rand -hex 48)"
read -rsp "MongoDB app password (campuscare_app — hex from Step 2.4): " APP_DB_PASS; echo

sudo sed -i \
  -e "s|campuscare\.example\.edu\.eg|${DOMAIN}|g" \
  -e "s|REPLACE_WITH_APP_DB_PASSWORD|${APP_DB_PASS}|g" \
  -e "s|REPLACE_WITH_OUTPUT_OF_openssl_rand_hex_48|${JWT_SECRET}|g" \
  /opt/campuscare/server/.env

sudo chown root:campuscare /opt/campuscare/server/.env
sudo chmod 640 /opt/campuscare/server/.env
unset JWT_SECRET APP_DB_PASS
```

Edit `/opt/campuscare/server/.env` with `sudo nano` if you need to:
- replace `MONGODB_URI` with an Atlas SRV URI, and/or
- fill `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` (all three are required when `STORAGE_DRIVER=cloudinary`), and/or
- switch to local disk uploads by setting `STORAGE_DRIVER=local` (leave Cloudinary empty; `UPLOAD_DIR=/var/lib/campuscare/uploads` and `PUBLIC_API_URL=https://${DOMAIN}` are already set).

> Production env validation refuses to start the API (and the Step 4 bootstrap) if `STORAGE_DRIVER=cloudinary` has an incomplete Cloudinary triple, or if `STORAGE_DRIVER=local` lacks `UPLOAD_DIR`/`PUBLIC_API_URL`.

**Local uploads only (`STORAGE_DRIVER=local`):** public item photos go in `uploads/items/` and may be read by Nginx, while private claim evidence is stored in `uploads/claims-private/` and stays owner-only. Prepare these permissions once:

```bash
sudo chmod 711 /var/lib/campuscare /var/lib/campuscare/uploads
sudo install -d -o campuscare -g www-data -m 2750 /var/lib/campuscare/uploads/items
```

In Step 5.2, also uncomment the optional `/uploads/items/` and `/uploads/` blocks in `/etc/nginx/sites-available/campuscare.conf`. Never enable a Nginx location for private claim evidence (`uploads/claims-private/`).

> `.env` is mode `640 root:campuscare`, readable by the API service and backup unit. `NODE_ENV=production` is also set in the systemd unit; keep it `production` in `.env` too because systemd `EnvironmentFile` values override `Environment=`. Keep `DEMO_MODE=false` and `ALLOW_DEMO_MODE_IN_PRODUCTION` unset/false (that opt-in is only for the Vercel showcase, never this VPS), and use a non-localhost `CLIENT_URL` (the API refuses localhost origins and placeholder JWT secrets in production).

---

## 4. Create the first production `SUPER_ADMIN` (no demo seed)

> **Do NOT run `npm run seed` on production.** It drops the database and inserts demo accounts/data. Server `DEMO_MODE=false` and client `VITE_DEMO_MODE=false` keep demo login disabled.

The compiled server ships a safe, idempotent production bootstrap flag, `node dist/seed/seed.js --bootstrap-admin`, which creates **only** the initial `SUPER_ADMIN` (never wipes data, never creates demo users). It reads `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD`, `BOOTSTRAP_ADMIN_NAME` and `BOOTSTRAP_ADMIN_DEPARTMENT` from the environment:

```bash
read -rp "SUPER_ADMIN email: " BOOTSTRAP_ADMIN_EMAIL
read -rp "SUPER_ADMIN full name [Super Administrator]: " BOOTSTRAP_ADMIN_NAME
read -rp "SUPER_ADMIN department (optional): " BOOTSTRAP_ADMIN_DEPARTMENT
read -rsp "SUPER_ADMIN password (12-72 chars): " BOOTSTRAP_ADMIN_PASSWORD; echo

sudo -u campuscare env \
  BOOTSTRAP_ADMIN_EMAIL="$BOOTSTRAP_ADMIN_EMAIL" \
  BOOTSTRAP_ADMIN_PASSWORD="$BOOTSTRAP_ADMIN_PASSWORD" \
  BOOTSTRAP_ADMIN_NAME="${BOOTSTRAP_ADMIN_NAME:-Super Administrator}" \
  BOOTSTRAP_ADMIN_DEPARTMENT="$BOOTSTRAP_ADMIN_DEPARTMENT" \
  /bin/bash -c 'cd /opt/campuscare/server && exec /usr/bin/node dist/seed/seed.js --bootstrap-admin'

unset BOOTSTRAP_ADMIN_EMAIL BOOTSTRAP_ADMIN_PASSWORD BOOTSTRAP_ADMIN_NAME BOOTSTRAP_ADMIN_DEPARTMENT
```

Expected output: `Bootstrapped initial SUPER_ADMIN <email>`. Re-running with the same email is safe (`already exists; no changes made`).

After Step 5, sign in at `https://${DOMAIN}` and create campus locations and staff accounts (`LOST_FOUND_MANAGER`, etc.) through the admin UI.

---

## 5. Enable services, Nginx + TLS, backups, and verify

### 5.1 API systemd service

```bash
sudo cp /opt/campuscare/deploy/systemd/campuscare-api.service /etc/systemd/system/campuscare-api.service
sudo systemctl daemon-reload
sudo systemctl enable --now campuscare-api.service
sudo systemctl status campuscare-api.service --no-pager
curl -fsS http://127.0.0.1:5000/health; echo
```

If it is not active, check `sudo journalctl -u campuscare-api -n 100 --no-pager` (common causes: wrong `.env` values, `.env` unreadable by `campuscare`, missing `/var/lib/campuscare/uploads` directory).

### 5.2 Nginx + Let's Encrypt (Certbot)

First obtain the certificate through a temporary HTTP-only config that serves the ACME webroot:

```bash
sudo apt-get install -y nginx certbot

sudo tee /etc/nginx/sites-available/campuscare-bootstrap.conf >/dev/null <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};

    location ^~ /.well-known/acme-challenge/ {
        root /var/www/certbot;
        default_type "text/plain";
        try_files \$uri =404;
    }

    location / {
        return 404;
    }
}
EOF

sudo ln -sf /etc/nginx/sites-available/campuscare-bootstrap.conf /etc/nginx/sites-enabled/campuscare-bootstrap.conf
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx

sudo certbot certonly --webroot -w /var/www/certbot -d "$DOMAIN" \
  --email "$CERTBOT_EMAIL" --agree-tos --no-eff-email --non-interactive
```

Now install the production config (placeholder domain replaced everywhere, including certificate paths):

```bash
sudo cp /opt/campuscare/deploy/nginx/campuscare.conf /etc/nginx/sites-available/campuscare.conf
sudo sed -i "s|campuscare\.example\.edu\.eg|${DOMAIN}|g" /etc/nginx/sites-available/campuscare.conf
sudo ln -sf /etc/nginx/sites-available/campuscare.conf /etc/nginx/sites-enabled/campuscare.conf
sudo rm -f /etc/nginx/sites-enabled/campuscare-bootstrap.conf /etc/nginx/sites-available/campuscare-bootstrap.conf
sudo nginx -t
sudo systemctl reload nginx
```

For `STORAGE_DRIVER=local`, uncomment the optional `/uploads/items/` and `/uploads/` blocks in `/etc/nginx/sites-available/campuscare.conf` (including the whitelisted flat-filename compatibility location if the API emits `/uploads/<uuid>.webp`; both serve only from `uploads/items/`), then run `sudo nginx -t && sudo systemctl reload nginx`.

Enable automatic renewal and reload Nginx after each renewal:

```bash
sudo install -d /etc/letsencrypt/renewal-hooks/deploy
sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh >/dev/null <<'EOF'
#!/usr/bin/env bash
systemctl reload nginx
EOF
sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
sudo systemctl enable --now certbot.timer
sudo certbot renew --dry-run
```

### 5.3 Backups, logrotate, and journald cap

```bash
sudo chmod 0755 /opt/campuscare/deploy/scripts/backup.sh
sudo cp /opt/campuscare/deploy/systemd/campuscare-backup.service /etc/systemd/system/
sudo cp /opt/campuscare/deploy/systemd/campuscare-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now campuscare-backup.timer
sudo systemctl start campuscare-backup.service
sudo systemctl status campuscare-backup.service --no-pager
sudo systemctl list-timers campuscare-backup.timer --no-pager
sudo ls -lah /var/backups/campuscare/
```

Optional off-VPS mirror via rsync over SSH (key-based auth; populate `known_hosts` first because the service sandbox mounts `/etc` and `/root` read-only):

```bash
sudo tee /etc/default/campuscare-backup >/dev/null <<'EOF'
# Optional off-VPS mirror read by campuscare-backup.service.
# Target must end with a slash and be reachable with key-based SSH auth.
# BACKUP_RSYNC_TARGET="backup@offsite.example.edu:/srv/backups/campuscare/"
# BACKUP_RSYNC_SSH_KEY="/etc/campuscare/backup_rsync_key"
# BACKUP_RSYNC_KNOWN_HOSTS="/etc/campuscare/known_hosts"
# RETENTION_DAYS=14
EOF

# One-time off-site setup example (then uncomment the settings above):
# sudo install -d -m 0700 /etc/campuscare
# sudo ssh-keygen -t ed25519 -N '' -f /etc/campuscare/backup_rsync_key
# sudo ssh-keyscan -H offsite.example.edu | sudo tee /etc/campuscare/known_hosts >/dev/null
# sudo chmod 600 /etc/campuscare/known_hosts
# Add /etc/campuscare/backup_rsync_key.pub to the off-site host's authorized_keys.
```

Log rotation for the dedicated Nginx logs, and journald size/retention cap:

```bash
sudo cp /opt/campuscare/deploy/logrotate/campuscare-nginx /etc/logrotate.d/campuscare-nginx
sudo chmod 0644 /etc/logrotate.d/campuscare-nginx
sudo logrotate --debug /etc/logrotate.d/campuscare-nginx

sudo install -d /etc/systemd/journald.conf.d
sudo cp /opt/campuscare/deploy/systemd/journald.conf.d/campuscare.conf /etc/systemd/journald.conf.d/campuscare.conf
sudo systemctl restart systemd-journald
journalctl --disk-usage
```

### 5.4 Verification and smoke tests

Health checks and services:

```bash
curl -fsS http://127.0.0.1:5000/health; echo
curl -fsS "https://${DOMAIN}/health"; echo
sudo systemctl is-active campuscare-api.service nginx campuscare-backup.timer
```

HTTPS redirect, security headers, and cache policy:

```bash
curl -sSI "http://${DOMAIN}/" | sed -n '1,6p'          # expect 301 -> https://...

curl -sSI "https://${DOMAIN}/" | grep -Ei '^(HTTP/|strict-transport-security|x-content-type-options|x-frame-options|referrer-policy|content-security-policy|cache-control)'

ASSET="$(ls /opt/campuscare/client/dist/assets | head -n 1)"
curl -sSI "https://${DOMAIN}/assets/${ASSET}" | grep -Ei '^(HTTP/|cache-control)'   # expect immutable
```

Dotfiles blocked (all must print `404`), SPA fallback works, demo login disabled:

```bash
for path in /.env /.git/config /.git/HEAD; do
  printf '%-14s -> ' "$path"
  curl -s -o /dev/null -w '%{http_code}\n' "https://${DOMAIN}${path}"
done

curl -s -o /dev/null -w 'SPA route: %{http_code} %{content_type}\n' "https://${DOMAIN}/lost-found/items"

curl -s -o /dev/null -w 'demo-login: %{http_code}\n' -X POST "https://${DOMAIN}/api/v1/auth/demo-login" \
  -H 'Content-Type: application/json' -d '{"role":"SUPER_ADMIN"}'                    # expect 404
```

SUPER_ADMIN login smoke test (prints a non-sensitive summary; expect `role: 'SUPER_ADMIN'` and `hasToken: true`):

```bash
read -rp "SUPER_ADMIN email: " ADMIN_EMAIL
read -rsp "SUPER_ADMIN password: " ADMIN_PASSWORD; echo
LOGIN_BODY="$(ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" node -e 'process.stdout.write(JSON.stringify({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD }))')"
LOGIN_RESPONSE="$(curl -fsS -X POST "https://${DOMAIN}/api/v1/auth/login" \
  -H 'Content-Type: application/json' -H 'Accept-Language: ar' \
  -d "$LOGIN_BODY")"
printf '%s' "$LOGIN_RESPONSE" | node -e 'let s="";process.stdin.on("data",(c)=>s+=c).on("end",()=>{const j=JSON.parse(s);console.log({email:j.user&&j.user.email,role:j.user&&j.user.role,hasToken:Boolean(j.token)});});'
unset ADMIN_PASSWORD LOGIN_BODY LOGIN_RESPONSE
```

Ports and listeners — confirm `27017` is loopback-only and the API is not exposed externally:

```bash
sudo ufw status numbered
sudo ss -tlnp | grep -E ':(80|443|5000|27017)\b' || true
# Expected: 127.0.0.1:27017 for mongod (never 0.0.0.0/*); :80/:443 for nginx.
# Port 5000 is only for nginx -> 127.0.0.1 and must be blocked externally by UFW.

# From your laptop/outside the VPS (both must fail/time out — never open 5000 or 27017):
# curl --max-time 5 "http://<VPS_PUBLIC_IP>:5000/health"
# nc -vz <VPS_PUBLIC_IP> 27017
```

Backup integrity and **restore drill** (restores into a throwaway `campuscare_restore_test` database, verifies it, then drops it):

```bash
DAY="$(sudo find /var/backups/campuscare -mindepth 1 -maxdepth 1 -type d -name '20??-??-??' -printf '%f\n' | sort | tail -n 1)"
echo "Latest backup: /var/backups/campuscare/${DAY}"
sudo ls -lah "/var/backups/campuscare/${DAY}"
sudo bash -c "cd /var/backups/campuscare/${DAY} && sha256sum -c SHA256SUMS"

# Uploads archive drill (when present)
if sudo test -f "/var/backups/campuscare/${DAY}/uploads.tar.gz"; then
  sudo rm -rf /tmp/campuscare-restore-drill
  sudo install -d -m 0700 /tmp/campuscare-restore-drill
  sudo tar -xzf "/var/backups/campuscare/${DAY}/uploads.tar.gz" -C /tmp/campuscare-restore-drill
  echo "uploads files restored: $(sudo find /tmp/campuscare-restore-drill -type f | wc -l)"
  sudo rm -rf /tmp/campuscare-restore-drill
fi

# MongoDB restore drill into a scratch database
read -rsp "Mongo admin (campuscare_admin) password: " MONGO_ADMIN_PASS; echo
RESTORE_URI="mongodb://campuscare_admin:${MONGO_ADMIN_PASS}@127.0.0.1:27017/?replicaSet=rs0&authSource=admin"
mongorestore --uri="$RESTORE_URI" --gzip \
  --archive="/var/backups/campuscare/${DAY}/mongodb.gz" \
  --nsInclude='campuscare.*' \
  --nsFrom='campuscare.*' --nsTo='campuscare_restore_test.*' \
  --drop
mongosh "$RESTORE_URI" --quiet --eval '
  const d = db.getSiblingDB("campuscare_restore_test");
  printjson({ users: d.users.countDocuments(), collections: d.getCollectionNames().sort() });
  d.dropDatabase();
  print("restore drill database dropped");
'
unset MONGO_ADMIN_PASS RESTORE_URI
```

---

## 6. Updating the application later

```bash
sudo chown -R "$USER":"$(id -gn)" /opt/campuscare
cd /opt/campuscare
git pull --ff-only
MONGOMS_DISABLE_POSTINSTALL=1 npm ci
VITE_API_URL=/api/v1 VITE_DEMO_MODE=false npm run build -w client
npm run build -w server
npm prune --omit=dev

sudo chown -R root:root /opt/campuscare
sudo chmod -R go-w /opt/campuscare
sudo chmod 755 /opt/campuscare /opt/campuscare/client
sudo chmod -R a+rX /opt/campuscare/client/dist
sudo chown root:campuscare /opt/campuscare/server/.env
sudo chmod 640 /opt/campuscare/server/.env
sudo chmod 0755 /opt/campuscare/deploy/scripts/backup.sh
sudo systemctl restart campuscare-api.service
```

If `deploy/nginx/campuscare.conf` or systemd units changed, re-copy them, re-apply the `${DOMAIN}` substitution to the Nginx config, and run `sudo nginx -t && sudo systemctl reload nginx` / `sudo systemctl daemon-reload`.

## 7. Troubleshooting quick checks

| Symptom | Check |
| --- | --- |
| API exits at start | `sudo journalctl -u campuscare-api -n 100 --no-pager`; validate `.env` (`JWT_SECRET` ≥ 32 chars, `MONGODB_URI`), `.env` permissions, and `/var/lib/campuscare/uploads` existence |
| Transactions fail | `mongosh --quiet -u campuscare_admin -p --authenticationDatabase admin --eval 'rs.status().members'`; ensure URI includes `replicaSet=rs0` |
| 502 Bad Gateway | `sudo systemctl status campuscare-api` and `curl -fsS http://127.0.0.1:5000/health` |
| 413 on photo upload | Ensure the deployed config has `client_max_body_size 20m;`, then `sudo nginx -t && sudo systemctl reload nginx` |
| Uploads 503 / API exits with env error | Production requires all three `CLOUDINARY_*` values **or** `STORAGE_DRIVER=local` with `UPLOAD_DIR=/var/lib/campuscare/uploads` and `PUBLIC_API_URL=https://${DOMAIN}`, plus the optional Nginx uploads block |
| Local item photo URLs 404 under Nginx | Check `PUBLIC_API_URL` and that the optional `/uploads/items/` block is uncommented (`nginx -t && systemctl reload nginx`); the public URL path must match the directory exposed by Nginx |
| Certbot renewal fails | `sudo nginx -t`, confirm port 80 passes `/.well-known/acme-challenge/` to `/var/www/certbot`, run `sudo certbot renew --dry-run` |
| Backup fails | `sudo journalctl -u campuscare-backup -n 100 --no-pager`; verify `mongodump --version`, `MONGODB_URI`, and `ls -ld /var/backups/campuscare` |


---

## Appendix: Vercel showcase/trial (NOT production)

The Vercel deployment is a trial/showcase only; real production is this
VPS. The merge branch ships a serverless adapter (`server/api/index.js` +
`server/vercel.json`) so a git deploy of the backend project (root
directory `server`) works; the VPS systemd service never uses it.

Backend env on Vercel for the showcase:

```text
NODE_ENV=production
DEMO_MODE=true
ALLOW_DEMO_MODE_IN_PRODUCTION=true
CLIENT_URL=https://<frontend>.vercel.app
```

plus the usual `MONGODB_URI`, `JWT_SECRET` and Cloudinary values. The
frontend project needs `VITE_DEMO_MODE=true` so the one-click role
buttons render. Anyone with the showcase link can then enter as Super
Admin — acceptable for a trial, never for the VPS: there `DEMO_MODE=false`,
`ALLOW_DEMO_MODE_IN_PRODUCTION` stays unset/false, and the client is built
with `VITE_DEMO_MODE=false`.
