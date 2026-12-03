# TpayX Clone / Rebrand Setup Guide (For New Antigravity Conversation)

This archive is a clean, production-ready copy of the complete TpayX codebase (MySQL + Express Backend + React Admin Panel + Pre-built Web/Capacitor Frontend + Android Project + GitHub Actions CI/CD).

## Included Stack & Features
- **Database:** 100% MySQL (`backend/database/schema.sql`, `seed_data.sql`, `init_db.js`, `reset_users_keep_admin.js`). Supabase is completely removed.
- **Push Notifications:** Firebase Cloud Messaging (FCM) only (`backend/src/firebase.js` + `fcm_tokens` persisted in MySQL).
- **Rates & P2P Rules:** `3.5%` commission/bonus rate, strict real user bank details (no fake user accounts), `999999999999` placeholder only for Admin UPI fallback, no-cache Telegram support sync.
- **Deployment:** `deploy.sh`, `backend/ecosystem.config.json` (PM2 fork mode), `.github/workflows/deploy.yml`, `.github/workflows/build-apk.yml`.

## Checklist to Rebrand & Launch Under a New Name
When starting a new Antigravity conversation with this codebase, ask the agent to update:
1. **Brand Name & Domain:**
   - Replace `TpayX` / `tpayx.us.cc` with your new app name and domain across `backend/`, `admin-panel/`, `frontend/`, `deploy.sh`, and Nginx config.
2. **Android App Identity (`frontend/android/` & `frontend/capacitor.config.json`):**
   - Update `appId` (e.g., `com.newbrand.app`), `appName`, `applicationId` in `frontend/android/app/build.gradle`, `strings.xml`, `AndroidManifest.xml`, and `google-services.json`.
   - Generate a new signing keystore (`.jks`) if publishing separately.
3. **Database & Backend (`backend/.env`):**
   - Copy `backend/.env.example` to `backend/.env` and `backend/.env.production`.
   - Set a unique `PORT` (e.g. `5015` if hosting on the same VPS), `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `JWT_SECRET`, `APP_URL`, `ADMIN_URL`.
   - Run `npm install --production && node database/init_db.js`.
   - Upload your new `firebase-service-account.json` to `backend/src/firebase-service-account.json`.
4. **Admin Panel & PM2:**
   - Build `admin-panel` (`npm install && npm run build`).
   - Update PM2 process name in `backend/ecosystem.config.json` and `deploy.sh`, then start with `pm2 start ecosystem.config.json`.
5. **GitHub & Auto-Deploy:**
   - Push to a new GitHub repository and add `VPS_HOST`, `VPS_USER`, `VPS_PORT`, `VPS_SSH_KEY` in GitHub Secrets.
