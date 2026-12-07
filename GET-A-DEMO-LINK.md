# Get a browser link to SiteIQ in about 15 minutes (free, no coding)

This puts a **demo copy** of the app online at an address like `https://siteiq-demo.onrender.com`. Use it to try the app with your team on real phones.

**Demo limits:**
- Face matching is simulated: any face is accepted.
- Data may reset when the server restarts.
- The free server sleeps after 15 minutes without visitors, so the next open takes about a minute.

For real use, your developer follows `README.md` instead.

## Step 1: Put the files on GitHub (5 minutes)
1. Go to **github.com** and create a free account.
2. Click **+** (top right) → **New repository**. Name it `siteiq`, choose **Private**, then click **Create repository**.
3. On the next page, click **uploading an existing file**.
4. Unzip `siteiq-app.zip` on your computer. Open the `siteiq` folder, select **everything inside it** (including the `server`, `public`, `deploy`, `docs` and `test` folders), and drag it all into the GitHub page.
5. Click **Commit changes**.

## Step 2: Put it online with Render (5–10 minutes)
1. Go to **render.com** and click **Get Started**. Sign up with your **GitHub** account.
2. Click **New +** → **Blueprint**.
3. Connect your GitHub account if asked, and pick the `siteiq` repository.
4. Render shows the service **siteiq-demo** and asks for two values:
   - **ADMIN_MOBILE**: your 10-digit mobile number
   - **ADMIN_PIN**: a private 6-digit PIN
5. Click **Apply** (or **Deploy**). Wait about 5 minutes until the status says **Live**.
6. Your link is shown at the top of the service page, for example `https://siteiq-demo.onrender.com`.

## Step 3: Open it
- Open the link and log in with your mobile number and PIN. You are the admin.
- On a phone: open the link in Chrome, tap ⋮ → **Install app**, and allow the camera and location when asked.
- Demo logins for trying the other roles (PIN **111111**):
  - Storekeeper: 9000000002
  - Site engineer: 9000000003
  - Labour supplier: 9000000004
  - Project manager: 9000000005
  - Client: 9000000006 (sees project progress only)

  Anyone who has your link can try these logins, so change their PINs in **Setup → People and logins** if you share the link widely.

If a step looks different on screen, send me a screenshot and I'll guide you.
