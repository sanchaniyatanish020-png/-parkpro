# Client Handover Guide — ParkPro

## What the App Does
ParkPro is a fast, modern parking management system designed for parking operators and gate staff.
It lets staff scan customer QR passes instantly for vehicle entry and exit with automatic validity checks.
It records daily cash and UPI walk-ins with instant digital receipt generation.
It tracks parking slot occupancy in real time and works seamlessly offline if the internet drops.
It gives owners comprehensive visibility into collections, revenue reports, passes, and staff attendance.

## First Login & Initial Setup
1. **Sign in as Owner**: Navigate to your ParkPro web address and log in using your initial owner administrator credentials.
2. **Change your password immediately**: Open **Settings** (gear icon) → **Change password** and set a strong, private password.
3. **Configure your parking facility**: In **Settings**, update your site details:
   - **Site name** and **Capacity** (total parking slots available).
   - **Rates** for 2-wheelers, 4-wheelers/cars, and SUVs.
   - **UPI ID and Name** (to display dynamic payment QR codes for collections).
4. **Create individual staff accounts**: Go to the **Employees** page and add dedicated accounts for each gate operator with their assigned shifts or permissions, rather than sharing a single default account.

## Daily Operations
- **Gate Staff**:
  - **Scan passes**: Open the **Scan** tab to scan vehicle QR codes upon entry and exit.
  - **Record walk-in vehicles**: Use the **Walk-in** tab for daily/hourly visitors, collect fees, and issue receipts.
  - **History**: View recent entries, exits, and payment logs.
- **Facility Owner**:
  - **Manage Passes**: Create new monthly/custom passes, renew existing passes, and send WhatsApp reminders.
  - **Reports & Analytics**: Track daily, monthly, and all-time revenue, occupancy trends, and payment breakdowns.
  - **Staff Management**: Monitor shifts, hours worked, and duty status.

## How to Install on a Mobile Phone (PWA)
ParkPro is a Progressive Web App (PWA) that installs directly on staff and owner phones without requiring app store downloads:
- **Android (Google Chrome)**: Open your ParkPro URL, tap the browser menu (three dots in the top-right corner), and select **Install app** (or **Add to Home screen**).
- **iPhone / iOS (Safari)**: Open your ParkPro URL in Safari, tap the **Share** button (box with an upward arrow at the bottom), and select **Add to Home Screen**.

> [!NOTE]
> Camera access for QR barcode scanning requires a secure **HTTPS** connection. Always access the app via its `https://` domain.

## Database Backups
- **Creating a backup**: On the server terminal, run:
  ```bash
  npm run backup
  ```
- **Where backup files are stored**: Backups are saved as clean, timestamped SQLite snapshots in the `backups/` directory (e.g. `backups/parkpro-2026-11-29T...sqlite`).
- **Off-site backup reminder**: Regularly copy backup files off the server (to a secure office PC, cloud drive, or offsite storage) to prevent data loss in the event of hardware or VPS failure.

---

Support contact: <name, phone, email>
