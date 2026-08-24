# Microsoft (Entra + SharePoint) setup

Walkthrough for getting the four env vars the SharePoint source needs:

- `MICROSOFT_TENANT_ID`
- `MICROSOFT_CLIENT_ID`
- `MICROSOFT_CLIENT_SECRET`
- `SHAREPOINT_SITE_ID`

Two flavors below: **personal/dev tenant** (what Nina is running for the POC) and **enterprise tenant** (what a real client engagement looks like). The code path is identical — only the provisioning changes.

## A. Personal / dev tenant (POC path)

Assumes you're a tenant admin. ~10 min in the M365 portals.

### 1. Register the app

- `https://entra.microsoft.com` → **Applications → App registrations → New registration**.
- Name: `rosy-beaver`.
- Supported account types: **Accounts in this organizational directory only** (single tenant).
- Redirect URI: leave blank (app-only, not user sign-in).
- **Register**.

### 2. Capture Tenant ID + Client ID

On the app Overview:

- **Application (client) ID** → `MICROSOFT_CLIENT_ID`
- **Directory (tenant) ID** → `MICROSOFT_TENANT_ID`

### 3. Grant Sites.Selected (app-only)

Least-privileged: the app gets zero SharePoint access by default; a site owner (you) grants it read on specific sites in step 6.5. Preferred over `Sites.Read.All` (which would grant read across every site in the tenant) — same code path either way, but this matches what enterprise IT will require in a real engagement.

- Left nav → **API permissions → Add a permission → Microsoft Graph → Application permissions** (not Delegated).
- Check `Sites.Selected` → **Add permissions**.
- Click **Grant admin consent for <tenant>** → **Yes**.
- Confirm green checkmark under "Status".

### 4. Create a client secret

- Left nav → **Certificates & secrets → Client secrets → New client secret**.
- Description: `rosy-beaver-local` — Expires: 6 months (or your team's max).
- **Copy the Value column immediately** → `MICROSOFT_CLIENT_SECRET`. Not shown again.

### 5. Create a SharePoint site (if needed)

- `https://admin.microsoft.com` → **SharePoint admin center → Sites → Active sites → Create**.
- Team site → `Rosy Beaver POC` → finish.
- Note the URL: `https://<tenant>.sharepoint.com/sites/RosyBeaverPOC`.

### 6. Get the Site ID

- `https://developer.microsoft.com/en-us/graph/graph-explorer` → sign in as M365 admin.
- Run: `GET https://graph.microsoft.com/v1.0/sites/<tenant>.sharepoint.com:/sites/RosyBeaverPOC`.
- Copy the `id` field → `SHAREPOINT_SITE_ID`. Format: `<tenant>.sharepoint.com,<guid>,<guid>`.

### 6.5. Grant your app read on the site

Because we used `Sites.Selected` in step 3, the app has no site access yet. Grant it explicitly on this one site:

- In Graph Explorer, click the **"Modify permissions"** tab and consent to `Sites.FullControl.All` **for Graph Explorer itself** (not your app — this scope lets the Explorer make the grant call). Your app's permissions are unchanged.
- Change the HTTP verb to `POST`.
- URL: `https://graph.microsoft.com/v1.0/sites/{SHAREPOINT_SITE_ID}/permissions`
- Request body:

```json
{
  "roles": ["read"],
  "grantedToIdentities": [{
    "application": {
      "id": "<your MICROSOFT_CLIENT_ID>",
      "displayName": "rosy-beaver"
    }
  }]
}
```

Expected response: 201 Created with the new permission object. Repeat this call once per site you want the app to read.

### 7. Seed the site

- SharePoint site → **Documents** library → drag in a `.docx` + a `.md` containing content relevant to a test prompt. Gives the pipeline something to find on first run.

---

## B. Enterprise tenant (real engagement path)

Same end state, very different social process. Plan for **days to weeks**, not minutes. Almost none of this is code work — it's approvals.

### What changes

| Step | Personal | Enterprise |
|---|---|---|
| App registration | You do it | IT / Entra admin does it (or approves your request) |
| Admin consent for `Sites.Selected` | You click it | Global admin ticket + security review |
| Client secret | You generate | Many enterprises **disable secrets** and require certificate auth |
| Per-site grant (Graph POST) | You do it against your own site | Owner of each SharePoint site runs it — you can't do it yourself |
| SharePoint site | You create | Owner grants your app access to their existing site |
| Secret rotation | Whenever | Enforced 90/180-day rotation, calendar reminder mandatory |

### The two things that catch people out

**1. Site-owner cooperation is a real dependency.**
`Sites.Selected` (same permission as personal) means the app has zero access until each site's owner runs the grant POST for you. In an enterprise, that's a different human per site — sometimes multiple, if you need several sites. Line them up before the tenant admin ticket, not after.

Site-owner grant call (they run this, you can't):

```
POST https://graph.microsoft.com/v1.0/sites/{site-id}/permissions
{
  "roles": ["read"],
  "grantedToIdentities": [{
    "application": {
      "id": "<your app client id>",
      "displayName": "rosy-beaver"
    }
  }]
}
```

**2. Certificate auth instead of client secret.**
Many enterprises disable client secrets entirely (they're just passwords). You upload a certificate to the app instead, and auth with the private key.

Code impact: swap `ClientSecretCredential` for `ClientCertificateCredential` in the auth line. New env vars: `SHAREPOINT_CERT_PATH` + `SHAREPOINT_CERT_PASSWORD` (or use Azure Key Vault). ~20 lines of code, well-documented in `@azure/identity`.

### Request template for IT

If your enterprise requires an intake ticket, this is roughly what to ask for:

> Please register an Entra (Azure AD) application named `rosy-beaver` in our tenant with:
>
> - **Single tenant** (this directory only)
> - **App-only permission**: `Sites.Selected` (Microsoft Graph) — NOT `Sites.Read.All`
> - **No redirect URI** (app-only, not delegated / interactive)
> - **Auth method**: certificate (I will provide the public key), OR client secret if certs are disallowed for this class of app
> - **Admin consent** granted for the permission above
>
> After registration, please send back: tenant ID, client ID, and either the secret Value or a confirmation the uploaded cert is active. I will then request site-level `read` access from the owner of each SharePoint site the tool needs to search.

### Pre-work before you file the ticket

- Confirm which SharePoint sites the tool will need to read. `Sites.Selected` is per-site.
- Confirm who owns each site (they grant access, not IT).
- Confirm your enterprise's auth-method policy (secret vs cert) — check with IT before generating a cert nobody will accept.
- If you'll rotate secrets/certs: put the expiration on a shared calendar the day it's issued.

---

## Verify the setup (either flavor)

Once the env vars are in `.env`, run:

```bash
npm run doctor
```

Should show `[sharepoint] OK` with a count of accessible items. If it fails:

- `401 unauthorized` → secret wrong or expired, or admin consent not granted.
- `403 forbidden` on site query → `Sites.Selected` is granted at the tenant but the site-level PATCH grant (step 6.5) hasn't been run for this site yet.
- `404 not found` on site query → `SHAREPOINT_SITE_ID` malformed. The format must be `hostname,guid,guid`, all three parts.
