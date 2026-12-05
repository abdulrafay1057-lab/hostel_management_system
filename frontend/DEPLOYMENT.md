# Frontend deployment configuration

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
