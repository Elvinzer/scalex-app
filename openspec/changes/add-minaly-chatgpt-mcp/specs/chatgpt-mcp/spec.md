## Purpose

Allow users to consult the figures they can see in Minaly from a private ChatGPT connection.

## ADDED Requirements

### Requirement: Business-scoped OAuth
Minaly SHALL allow ChatGPT's verified Client ID Metadata Document client to obtain an MCP-only grant after the user signs into Minaly and approves one business. Authorization SHALL use PKCE S256, validate the exact redirect URI and resource, and support token renewal and revocation.

#### Scenario: Approve and disconnect
- **WHEN** an authorized member approves one business and the client exchanges the authorization code with valid PKCE
- **THEN** the client can use the tools allowed by current permissions until the grant expires or is disconnected

#### Scenario: Reject invalid or replayed credentials
- **WHEN** a client sends a reused code, wrong verifier, wrong resource, expired token or revoked grant
- **THEN** Minaly rejects the request before reading business data

### Requirement: Read existing business results
The server SHALL expose cash collected and contracted revenue, the current bottleneck, and CRM performance by acquisition source with existing calculations and authorization.

#### Scenario: Match the dashboard
- **WHEN** ChatGPT requests performance, diagnosis or CRM results
- **THEN** Minaly returns aggregate values for the authorized business, with period, data availability and a link to the source view

#### Scenario: Enforce current permissions
- **WHEN** a member loses access to the business or to a module
- **THEN** subsequent operations for that business or module are rejected without returning its data
