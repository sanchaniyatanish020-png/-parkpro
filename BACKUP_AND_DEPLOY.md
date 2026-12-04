# ParkPro — Database Persistence, Backup & Restore Guide

> [!WARNING]
> Always start with a fresh, empty database in production. Never copy a local development database, because it contains demo accounts (admin123 / staff123).

## 1. Deploy on a VPS (Bigrock / Ubuntu with PM2 + Nginx)

1. **Install Node.js 22+ & PM2**:
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
   sudo apt-get install -y nodejs nginx certbot python3-certbot-nginx
   sudo npm install -g pm2
   ```

2. **Clone repository**:
   ```bash
   git clone <REPO_URL> /var/www/parkpro
   cd /var/www/parkpro
   ```

3. **Configure Environment**:
   ```bash
   cp .env.production.example .env
   # Set JWT_SECRET (32+ chars), SEED_ADMIN_PASSWORD, SEED_STAFF_PASSWORD, etc.
   nano .env
   ```

4. **Install Dependencies & Build**:
   ```bash
   npm ci
   npm run build
   ```

5. **Start with PM2**:
   ```bash
   sudo mkdir -p /var/lib/parkpro
   sudo chown -R $USER:$USER /var/lib/parkpro
   pm2 start ecosystem.config.cjs
   pm2 save
   pm2 startup
   ```

6. **Enable Nginx & HTTPS with Certbot**:
   ```bash
   sudo cp deploy/bigrock-nginx.conf.example /etc/nginx/sites-available/parkpro.conf
   # Update server_name to your domain in /etc/nginx/sites-available/parkpro.conf
   sudo nano /etc/nginx/sites-available/parkpro.conf
   sudo ln -s /etc/nginx/sites-available/parkpro.conf /etc/nginx/sites-enabled/
   sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d yourdomain.com
   sudo certbot renew --dry-run
   ```

## 2. Database Persistence on Render
ParkPro stores all data in SQLite (`DB_PATH`, defaulting to `./data/parkpro.db` in WAL mode).

- **Render Free Plan**: The local filesystem is ephemeral and resets on service restarts/redeploys.
- **Permanent Persistence on Render**:
  1. Upgrade the Render web service from **Free** to **Starter** (or higher).
  2. In Render Dashboard → **Disks** → **Add Disk**:
     - **Mount Path**: `/var/data`
     - **Size**: `1 GB` (sufficient for thousands of passes and scans)
  3. In Render Dashboard → **Environment** → **Add Environment Variable**:
     - `DB_PATH=/var/data/parkpro.db`
     - `DEMO_LOGIN=false` (recommended for production)

## 3. Manual Backup (Local or Server)
Run the backup script:
```bash
npm run backup
```
Or execute Node.js directly:
```bash
DB_PATH=/var/lib/parkpro/parkpro.db node scripts/backup-sqlite.mjs
```
The script validates the source with `PRAGMA quick_check`, creates a consistent snapshot with `VACUUM INTO`, verifies the backup, and keeps the newest 14 snapshots by default. Set `BACKUP_RETENTION` to change the retention count.

## 4. Daily Backup (Cron)
Set up a daily automated cron job on your VPS to create a clean database snapshot every day at 2:00 AM:
```bash
sudo mkdir -p /var/backups/parkpro
sudo chown $USER:$USER /var/backups/parkpro
crontab -e
```
Add the following line:
```cron
0 2 * * * cd /var/www/parkpro && DB_PATH=/var/lib/parkpro/parkpro.db BACKUP_DIR=/var/backups/parkpro /usr/bin/npm run backup >> /var/log/parkpro-backup.log 2>&1
```

> [!IMPORTANT]
> **Off-site backup reminder**: Always copy backups off the server regularly (e.g. via `rsync`, `scp`, or an automated S3/cloud storage sync). Storing backups solely on the same server or VPS does not protect against hardware failure or VPS termination.

## 5. Restore from Backup
1. Stop the ParkPro server (`pm2 stop parkpro` or `Ctrl+C`).
2. Replace the database (e.g., `/var/lib/parkpro/parkpro.db` or `data/parkpro.db`) and remove stale `-wal` and `-shm` files:
   ```bash
   cp /var/backups/parkpro/parkpro-YYYY-MM-DD.sqlite /var/lib/parkpro/parkpro.db
   rm -f /var/lib/parkpro/parkpro.db-wal /var/lib/parkpro/parkpro.db-shm
   ```
3. Restart the server (`pm2 start parkpro` or `npm start`).
