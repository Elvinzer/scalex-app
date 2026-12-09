## Context

ChatGPT needs a remote OAuth resource. Minaly uses Supabase for browser identity and Drizzle services for business data.

## Decisions

- Use the official MCP TypeScript SDK with a stateless HTTP endpoint on Next.js.
- Use a pre-registered confidential ChatGPT client. Supabase authenticates the user in the browser. Minaly issues opaque tokens restricted to the MCP, with PKCE S256, exact resource and callback checks, and hashed credentials in Postgres. A dedicated token avoids exposing a Supabase session to a third party.
- Keep authorization and revocation business-scoped. Resolve the user's current permissions before each tool runs.
- Project explicit aggregate data from the dashboard, diagnosis and CRM calculations. Return periods, source links and data availability.

## Migration Plan

Apply the generated Drizzle migration before enabling the OAuth client configuration. Verify with a disposable Postgres database and a private ChatGPT installation.
