# SiteIQ – internal field app

A phone app (installable from the browser) plus web dashboard for your own sites:

- **Material:** receipts against purchase orders (GRN), issues to work, live stock, minimum-stock alerts, reconciliation of material used against norms, and every edit kept in history.
- **Labour:** attendance by **face check-in only**, using Amazon Rekognition with a site-boundary check. There is no way to type a headcount. Labour suppliers have their own login for their own workers, and check-ins made on a supplier's phone are flagged for the site engineer to review.
- **Expenses:** bill photos are attached; amounts up to a per-site limit are approved automatically, and the rest go to the admin.
- **Vendor bills:** each bill is matched three ways against the purchase order and the material received. The app pays only what was received at the PO rate and never pays the same delivery twice.
- **Works offline:** receipts, issues, expenses and face check-ins are saved on the phone and sent when signal returns.
- **Setup and records:** admin setup screens, CSV exports for accounts and Tally, and an activity log.

Built for one company with 15–50 users. It is the pilot for the SiteIQ product: when you are ready to sell to other contractors, this code base and the data model are the starting point.

---

## Who sees what

| Role | Can do | Never sees |
|---|---|---|
| **Admin** (owner, project manager, accounts) | Everything on all sites: approvals, bills, setup, exports | – |
| **Site engineer** | Material, reconciliation, labour, face enrolment and check-in, output, expenses (add), bills (view) | Setup, approvals |
| **Storekeeper** | Stock available, receive and issue material, edit own entries made today (reason required) | Any rupee value, rates, bills, expenses, labour, other people's entries |
| **Labour supplier** | Face check-in of their own registered workers at their sites | Rupee values, other contractors, material, bills |

These rules are enforced **on the server**, not just hidden on screen. A built-in safety net also blocks any response with a money field from reaching a storekeeper or supplier, and automated tests check this (see Tests).

---

## What it costs to run

| Item | Approximate cost |
|---|---|
| Server (2 GB RAM, Mumbai region: AWS Lightsail, DigitalOcean Bangalore, etc.) | ₹1,000–2,000 a month |
| Domain name | ₹800–1,500 a year |
| HTTPS certificate | Free (Caddy) |
| Amazon Rekognition face matching | $0.001 per check-in photo; 2,000 check-ins a month ≈ $2. Storing faces: $0.00001 per face per month. See [AWS pricing](https://aws.amazon.com/rekognition/pricing/) |
| Off-site backups (S3) | Under ₹100 a month |

---

## Deploy (for the developer): about half a day

### 1. Server
Ubuntu 22.04 or 24.04, 2 GB RAM, 20 GB disk, in an Indian region. Point a domain (for example `app.yourcompany.in`) to its IP address.

```bash
sudo apt update && sudo apt install -y curl sqlite3 debian-keyring debian-archive-keyring apt-transport-https
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs build-essential
# Caddy (automatic HTTPS)
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
```

### 2. App
```bash
sudo useradd --system --home /opt/siteiq siteiq
sudo mkdir -p /opt/siteiq /var/lib/siteiq && sudo chown siteiq /var/lib/siteiq
# copy this folder to /opt/siteiq (git clone or scp), then:
cd /opt/siteiq && sudo npm ci --omit=dev
sudo cp .env.example .env && sudo nano .env        # fill in (see step 3)
sudo chown -R siteiq /opt/siteiq
```

### 3. Amazon Rekognition (face matching)
1. Create an AWS account (or use the company's). Region: **Asia Pacific (Mumbai) ap-south-1**.
2. IAM → create a user `siteiq-app` with **only** the policy in `deploy/rekognition-policy.json` (put your 12-digit account id in it).
3. Create an access key for that user and put it in `.env` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`).
4. The app creates the face collection by itself on first use.

`FACE_MATCH_THRESHOLD=95` is the minimum similarity (%) to accept a face. Raise it to be stricter. Keep it at 95 or above.

### 4. Run it
```bash
sudo cp deploy/siteiq.service /etc/systemd/system/ && sudo systemctl daemon-reload && sudo systemctl enable --now siteiq
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile && sudo nano /etc/caddy/Caddyfile   # set your domain
sudo systemctl reload caddy
# First admin login (use the owner's mobile number and a private PIN)
cd /opt/siteiq && sudo -u siteiq env $(cat .env | xargs) node server/setup.js create-admin --name "Owner Name" --mobile 98XXXXXXXX --pin 123456
```
Open `https://app.yourcompany.in`. HTTPS is required, because phones allow the camera and location only on secure sites.

### 5. Backups (do not skip)
```bash
sudo chmod +x deploy/backup.sh
sudo crontab -e     # add:  30 1 * * * DB_PATH=/var/lib/siteiq/siteiq.db UPLOAD_DIR=/var/lib/siteiq/uploads /opt/siteiq/deploy/backup.sh
```
Set `S3_BUCKET` in that line to also copy backups off the server. **Test a restore once**: copy a backup `.db` file to a test machine and start the app with it.

### 6. Updates
Copy the new code to the server, run `npm ci --omit=dev`, then `sudo systemctl restart siteiq`. The database schema is created and extended automatically.

### Try it before going live
`node server/setup.js demo` adds a sample site with sample data and five demo logins (PIN 111111): storekeeper 9000000002, site engineer 9000000003, labour supplier 9000000004, project manager 9000000005, client 9000000006. **Do this on a test copy only, not on the live server.** On a laptop without AWS, leave `NODE_ENV` unset and the app uses a fake face matcher that accepts any face. The app refuses to use the fake matcher in production.

---

## First-time setup (for the admin), in the app under **Setup**

1. **Sites:** name, and the site's latitude and longitude (long-press the site centre in Google Maps) with a boundary radius (250 m is a good start).
2. **Materials:** name and unit.
3. **Opening stock and minimum levels:** for each site.
4. **Vendors and labour suppliers.**
5. **Purchase orders:** with materials, quantities and rates.
6. **Work items and norms:** for example "RCC M25 slab – 5th floor", with cement 8 bags per cum. Use your own norms.
7. **Labour gangs:** supplier, trade, planned headcount, and the output norm per worker-day.
8. **Workers:** add them; use "Add several workers at once" for a list.
9. **People and logins:** mobile number, role, sites, and a 6-digit PIN (give each person their PIN privately).
10. The site engineer then **enrols each worker's face** (Labour → Workers → Enrol face), after seeing their ID and collecting the signed consent form (`docs/consent-form.md`).

**Installing on phones:** open the address in Chrome, tap ⋮ → **Install app** (or **Add to Home screen**), then allow camera and location when asked.

---

## Face attendance: how it works and its limits

- **Check-in:** a live camera photo (no gallery uploads), then a location check, then a face search against enrolled workers. The check-in is accepted only if the face matches **this** worker at 95% or more.
- **Proxy attempts:** if the face matches a **different** registered worker, the check-in is rejected and the site engineer gets a "possible proxy attendance" alert.
- **Supplier check-ins:** check-ins from a supplier's phone are marked "to review". The engineer opens the photo and confirms or rejects it; rejected check-ins don't count.
- **Offline check-ins:** check-ins taken without signal are verified when they reach the server (within 24 hours). They are marked "sent late" if they arrive more than 30 minutes after capture.
- **Not included yet: a liveness check** (proof the photo is of a live person, not a photo of a photo). Until it's added, the safeguards are live-camera-only capture, the site boundary, the supplier review step and photo retention for audits. Amazon offers *Face Liveness* (about $0.015 per check) as an upgrade; it needs an extra camera component in the app. Plan it for version 2, before giving supplier logins to many contractors.

## Privacy (India's DPDP Act 2023)

Face data is sensitive personal data. The app is built to help you comply:
- **Consent before enrolment:** consent is required (the app records it), and you keep the signed form (`docs/consent-form.md`, English and Hindi).
- **No full ID numbers:** only the ID type and the last 4 digits are stored.
- **Photo retention:** check-in photos are deleted automatically after `PHOTO_RETENTION_DAYS` (default 90); attendance records stay.
- **Leaving workers:** deactivating a worker deletes their face from Amazon and their enrolment photo.
- **Restricted photo access:** photos are visible only to admins and that site's engineers.

**Have a lawyer review** the consent form, your retention period and your privacy notice before you start.

---

## Tests
```bash
npm install && npm test
```
15 automated checks:
- the storekeeper and supplier never receive money fields;
- each role is refused the screens it shouldn't use;
- storekeepers can edit only their own entries made today, and every edit keeps its history;
- offline re-sends don't duplicate entries;
- issues can't exceed stock;
- the reconciliation maths is correct;
- bills pay only what was received, never twice, at the PO rate;
- wrong faces are rejected and the same worker can't check in twice in one day;
- the site boundary is enforced;
- photos are protected and face data is deleted when a worker leaves.

## Code map
```
server/   Node.js + Express API, SQLite database (schema.sql), face providers (face.js), role rules
public/   The phone app: plain JavaScript modules, service worker for offline use
test/     Automated tests
deploy/   systemd service, Caddy (HTTPS), backup script, AWS policy
docs/     Worker consent form
```
SQLite comfortably handles one company with dozens of users. When SiteIQ becomes a product for many companies, move to PostgreSQL and add per-company separation. The table design already carries a site on every record to make that easier.

## Rates (CPWD DAR)

The **Rates** tab (admins and site engineers only; storekeepers and labour suppliers cannot open it) lets you:
- search the CPWD Delhi Analysis of Rates by item code (`5.1.3`, or `5` for a whole chapter) or by words (`brick 1:6`, `excav rock`);
- open an item to see its rate and full analysis: materials, labour, machinery, water charges, CP & OH;
- apply a cost index, and build a quick estimate with a tendered percentage above or below, for percentage-rate contracts. You can download the estimate as a CSV file.

**Loading the data:** put DAR JSON files in `data/dar/`. Any edition not already loaded is loaded when the server starts. Or run:

    node server/setup.js import-dar data/dar/dar-2023.json

Importing an edition again replaces it.

The app ships with **CPWD DAR 2023 (Civil), Vol. I & II** already extracted: `data/dar/dar-2023-civil.json`. It holds 3,131 analysed items and 2,403 basic rates (materials, labour, machinery hire). Figures are as printed, including the few misprints in the book. "Say" is the item rate.

For a new edition, convert the PDFs and check them with the tools in `tools/dar/`:

    pdftotext -layout DAR_Vol_I.pdf v1.txt && pdftotext -layout DAR_Vol_II.pdf v2.txt
    python3 tools/dar/parse_dar.py v1.txt v2.txt data/dar/dar-2025-civil.json   # change "edition" inside the script first
    python3 tools/dar/verify.py data/dar/dar-2025-civil.json                    # arithmetic checks

## Plan (construction planning and progress)

The **Plan** tab (admins and site engineers; storekeepers and labour suppliers cannot open it):

- **Plan per activity:** group (block / floor / stage), planned quantity, planned start and finish, optional rate and DAR code. Add these in Setup → Work items, plan and norms, or import the whole plan from Excel (Setup → Import plan, or Plan → Import plan; the template is downloadable there). Each site has a working-week setting (Mon–Sat by default).
- **Targets:** a straight-line plan spreads each activity's quantity over the working days between start and finish. That gives the day, week and month targets automatically. The engineer or PM can set a different target for a week or a month; the day target then comes from the week's target.
- **Daily progress (DPR):** quantity done per activity, manpower by gang/trade (pre-filled from that day's face check-ins for gangs assigned to the activity), and remarks. Works offline. Site engineers can enter or correct the last 3 days; admins any past day.
- **Tracking:** day / week / month views of target vs achieved, % complete vs % planned, status (on track, behind, critical = more than 10% of scope behind), man-days and output per man-day, required rate to finish on time, recent pace and forecast finish. Material issued by the store to each activity is compared with work done × norm.
- **Reports:** CSV download for any day, week or month (activities, manpower by trade, material). Activities behind plan, and a missing daily entry after 4 pm, appear on the Home screen.

Admins now open Setup from the ☰ menu.

## Roles

| Role | Sees and does |
|---|---|
| Admin (owner) | Everything on all sites: set-up, logins, approvals of expenses and bills. |
| Project manager | Everything a site engineer can do on their assigned sites, plus: edit the plan (add/change activities, import from Excel), correct progress for any past day, and a "My sites" view on Home showing each site's progress and whether its engineers entered today's DPR. Cannot create logins, change set-up or approve bills/expenses above the site limit. |
| Site engineer | Daily progress, targets, material, labour and face check-in, expenses, bills (view), DAR rates on their sites. Can correct progress for the last 3 days. |
| Storekeeper | Material receipts and issues, quantities only (no rates or values). |
| Labour supplier | Face check-in of their own workers only. |
| Client | Project progress only, read-only: day/week/month targets vs achieved, % complete vs planned, status, forecast finish, progress chart and man-days by trade. Never sees rates, values, material, vendor names, internal remarks or who entered what (enforced on the server). |
