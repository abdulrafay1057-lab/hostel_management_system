# Frontend deployment configuration

## Public application routes

`#/apply` and `#/track-application` render outside the authenticated application
providers and do not request operational Student, Room, Payment, Maintenance,
Activity, or account data. Visiting either route while signed in does not log the
user out or clear the stored HMS session. The public application requests do not
send that session token; returning to a protected route restores the session
through the normal `/auth/me` check. Applicant tracking credentials remain in
page memory only and are not stored in browser persistence or the URL.

The frontend API client reads `VITE_API_BASE_URL` at Vite build time. It
currently expects an absolute backend URL. Set it in the frontend deployment
environment to the backend origin or API base URL for that deployment. The
client normalizes the value to exactly one trailing `/api` path. For example,
provide your backend origin or a value already ending in `/api`; trailing
slashes are accepted. Relative and same-origin values such as `/api` are
currently unsupported.

When `VITE_API_BASE_URL` is not set, the development default is
`http://localhost:5000/api`.

For production deployments, provide the absolute backend API URL at build time.
For local production builds, configure the variable in an ignored local Vite
environment file such as `frontend/.env.production.local`, or set it in the
hosting platform's build environment. Rebuild the frontend after changing it;
Vite embeds `VITE_*` values in the client bundle.

Values exposed through `VITE_*` are public to anyone who downloads the
frontend. Use this variable only for a non-secret API URL. Never put secrets,
passwords, tokens, private credentials, database connection strings, or other
sensitive values in frontend environment variables.

## Production Content Security Policy

The current application uses same-origin bundled JavaScript and local images,
plus the Google Fonts stylesheet (`fonts.googleapis.com`) and font files
(`fonts.gstatic.com`). The Dashboard has one inline style attribute for a
calculated progress-bar width. The app currently has no inline JavaScript,
external script host, or other external image requirement. Review these
requirements again if adding external resources or custom site scripts.

Apply CSP to production frontend HTML at its static host or HTTPS reverse
proxy. The backend serves the API and does not serve the frontend document.
The Vercel production build injects an enforced CSP meta policy using the exact
HTTPS origin from `VITE_API_BASE_URL`; its Vercel headers separately deny
framing and set baseline browser security headers. Meta CSP cannot enforce
`frame-ancestors`, so retain the Vercel `X-Frame-Options: DENY` response header.
Replace `<backend-origin>` with the exact origin used by
`VITE_API_BASE_URL`, without its `/api` path. Start in report-only mode, review
browser violations and normal application behavior, then enforce the reviewed
policy:

```text
Content-Security-Policy-Report-Only: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; style-src-attr 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://<backend-origin>; upgrade-insecure-requests
```

After review, change the header name to `Content-Security-Policy`. The policy
allows no inline scripts, `unsafe-eval`, wildcard sources, or unlisted API
origins. The narrowly scoped inline style-attribute allowance is required by
the current progress bar; remove it if that style moves to a stylesheet. The
backend API also sends a restrictive CSP (`default-src 'none'`, no script,
style, image, or frame sources) on API responses.

### Static hosting / Nginx example

This example is a template only. Replace hostnames and API origin with actual
deployment values, configure TLS certificates, and validate the selected
hosting platform's behavior before rollout:

```nginx
server {
    listen 443 ssl;
    server_name hms.example.edu;
    root /srv/harbor-hms;
    index index.html;

    add_header Content-Security-Policy-Report-Only "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; style-src-attr 'unsafe-inline'; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' https://api.example.edu; upgrade-insecure-requests" always;
    add_header Strict-Transport-Security "max-age=31536000" always;

    location / {
        try_files $uri $uri/ /index.html;
    }
}
```

HSTS and CSP behavior must be verified at the actual hosting edge after
deployment. This repository does not claim either has been deployed or
enforced.
