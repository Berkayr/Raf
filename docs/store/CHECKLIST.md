# Pre-Publish Manual Checklist for Raf

Complete every step below manually before publishing Raf to the Chrome Web Store (and, if applicable, Microsoft Edge Add-ons or Firefox Add-ons).

---

## 1. Developer Account and Identity Setup

- [ ] **Create Chrome Web Store Developer account:** Sign in to the Chrome Web Store Developer Dashboard with a dedicated maintainer Google account.
- [ ] **Pay the one-time USD 5 registration fee:** Complete the USD 5 developer registration payment and confirm account activation.
- [ ] **Enable Two-Step Verification (2SV):** Turn on 2-Step Verification on the Google account. Chrome Web Store requires 2SV before allowing extension uploads or updates.
- [ ] **Configure publisher contact details:** Verify the developer contact email in the dashboard and set the public Support URL to the repository's GitHub Issues page.
- [ ] **Complete the Trader / Non-trader declaration (EU DSA requirement):**
  - Select **Non-trader** if Raf is distributed free of charge outside any commercial/business activity (note: the store listing will display that the developer has not identified itself as a trader).
  - Select **Trader** only if publishing in a commercial or professional capacity, and be prepared to verify and publicly display a legal name, physical address, phone number, and email address as required by the Digital Services Act.

---

## 2. Privacy Policy URL and Repository Links

- [ ] **Publish `PRIVACY.md` at a public HTTPS URL:** Push `PRIVACY.md` to the public repository (or publish via GitHub Pages) so it is reachable without login.
- [ ] **Verify policy contents before linking:** Confirm the live URL renders `PRIVACY.md` cleanly, includes the verbatim Google APIs Limited Use sentence, contains no email placeholder text, and points contact requests to GitHub Issues and GitHub Security Advisories (`SECURITY.md`).
- [ ] **Set URLs in the Developer Dashboard:**
  - **Privacy policy URL:** Public HTTPS link to `PRIVACY.md` (under *Privacy practices*).
  - **Homepage URL:** Public HTTPS link to the Raf GitHub repository.
  - **Support URL:** Public HTTPS link to the repository's GitHub Issues tab.

---

## 3. Store Visual Assets

Prepare all required graphical assets using synthetic demo data (`tools/demo_library.py`), never personal browsing data:

- [ ] **Store icon — `128x128` px (PNG):** Verify `extension/icons/icon-128.png` is exactly `128x128` pixels and renders crisply on both light and dark store backgrounds.
- [ ] **Screenshots — `1280x800` px (PNG or JPEG, 24-bit without alpha channel):** Prepare 1 to 5 screenshots resized or captured at exact `1280x800` pixels (for example: main library view, dark theme / custom appearance, Sites view, onboarding consent screen, and settings/storage view).
- [ ] **Small promo tile — `440x280` px (PNG or JPEG, 24-bit without alpha channel):** Export a clean `440x280` promotional tile matching Raf branding without text clutter or unsubstantiated claims.

---

## 4. Packaging and Manifest Key Verification

- [ ] **Build the release package:** Run the packaging script from the repository root:
  ```bash
  python3 tools/package.py
  ```
- [ ] **Inspect the generated archive:**
  - Verify that only runtime extension files from `extension/` are included (no tests, `node_modules`, git metadata, or host Python files).
  - `tools/package.py` removes the development `"key"`; confirm the store Extension ID in the dashboard after creating the draft.
  - Confirm `"version"` in `extension/manifest.json` (`0.2.0` or the target release version) is incremented relative to any prior upload.

---

## 5. Verified CRX Uploads Setup

Configure Chrome Web Store **Verified CRX uploads** so updates require possession of the maintainer's private signing key in addition to dashboard access:

- [ ] **Generate an RSA signing key pair outside the git working tree:** Keep the `.pem` private key in offline/encrypted secret storage and verify it is excluded from git commits and release archives.
- [ ] **Opt in to Verified CRX uploads in the Chrome Web Store Dashboard:** Open the item's **Package** tab in the Developer Dashboard, enable **Verified uploads**, and upload the corresponding public key.
- [ ] **Produce and upload a signed `.crx` package:** Sign the packaged extension with the private `.pem` key (so its public key matches the registered Verified CRX public key) and upload the `.crx` file through the dashboard.

---

## 6. Update Helper `allowed_origins` with the Store Extension ID

When users install Raf from a browser store and later opt into Local helper mode, Chromium's native messaging host only accepts connections from extension IDs listed in `allowed_origins`:

- [ ] **Record the permanent Chrome Web Store Extension ID:** Copy the 32-character ID assigned to the item in the Chrome Web Store Developer Dashboard (and, if publishing to Microsoft Edge Add-ons, record the Edge Store ID as well).
- [ ] **Update helper installer templates:** Add `chrome-extension://<CWS_EXTENSION_ID>/` (and `chrome-extension://<EDGE_EXTENSION_ID>/` if applicable) to the Chromium native messaging host manifest `allowed_origins` list generated by `install-linux.sh`, `install-windows.ps1`, and doctor checks (`host/raf.py --doctor`), while keeping `chrome-extension://cmaeobgbijmgkiplaoleppfheiggdkmn/` so unpacked developer installs continue to work.
- [ ] **Verify `docs/INSTALL.md`:** Update any hardcoded reference stating that the extension ID must only be `cmaeobgbijmgkiplaoleppfheiggdkmn` so store users and `doctor` checks recognize both the unpacked ID and the store ID.
- [ ] **Tag/release helper scripts alongside the store release:** Ensure users downloading the repository to run `install-linux.sh` or `install-windows.ps1` get the updated `allowed_origins` list.

---

## 7. Store Dashboard Form Completion and Smoke Check

- [ ] **Paste listing metadata from `docs/store/LISTING.md`:** Name, Short Description (<= 132 characters), Detailed Description (including the prominent browsing-data disclosure), Category, and Single Purpose statement.
- [ ] **Enter every permission justification:** Paste justifications from `docs/store/LISTING.md` for all required permissions (`tabs`, `tabGroups`, `unlimitedStorage`, `storage`, `contextMenus`, `alarms`, `notifications`, `sidePanel`, `favicon`), optional permissions (`nativeMessaging`, `bookmarks`, `readingList`, `scripting`), and optional host permissions (`https://www.youtube.com/*`).
- [ ] **Set Remote code = `No`:** Paste the remote-code justification from `docs/store/LISTING.md`.
- [ ] **Complete Data Usage checkboxes and all 3 Certifications:** Check **Web history = Yes** and **Website content = Yes** (optional YouTube position), and make sure all other categories match `docs/store/LISTING.md`, and check all three Developer Data Usage Certification boxes.
- [ ] **Paste Reviewer Test Instructions:** Copy the step-by-step reviewer instructions from `docs/store/LISTING.md` so reviewers know Raf works immediately in Browser storage mode without installing Python or creating an account.
- [ ] **Manual clean-profile test before clicking Submit for Review:** Load the exact release build into a fresh browser profile, verify onboarding opens with automatic snapshots off, save and reopen tabs, test JSON export and `DELETE` erasure, and confirm zero console or Content Security Policy errors.
