## Why

Minaly users need to consult business results in ChatGPT using the same data and permissions as the dashboard.

## What Changes

- Add a private, read-only remote MCP server with tools for revenue, diagnosis and CRM performance.
- Add OAuth consent for one business, with disconnect and live permission checks.
- Verify the integration with a real MCP client and a private ChatGPT installation.

## Capabilities

### New Capabilities

- `chatgpt-mcp`: Authenticated access to Minaly business aggregates from ChatGPT.

## Impact

The Next.js deployment serves the MCP and OAuth endpoints. The integration reuses existing Minaly identity, permissions and business calculations and adds OAuth grant storage.
