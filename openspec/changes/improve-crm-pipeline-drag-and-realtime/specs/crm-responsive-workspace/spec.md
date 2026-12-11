## MODIFIED Requirements

### Requirement: Pipeline browsing scales independently by stage

The Pipeline SHALL use the business’s configured columns. The default configuration SHALL contain the five canonical CRM stages with localized labels. A configured board SHALL preserve its column order, names, colors and redirects, within the existing limit of 25 columns. Each column count SHALL represent all leads matching the active Pipeline filters regardless of how many cards are loaded. The system SHALL load leads in bounded batches per column instead of applying a single global batch limit to the entire board.

#### Scenario: Desktop user opens a populated Pipeline

- **WHEN** a user opens Pipeline at a viewport of at least 1024 CSS pixels
- **THEN** the board SHALL show all configured columns with their complete matching counts
- **AND** each column SHALL load an initial bounded set of lead cards
- **AND** the user SHALL be able to load more cards for one column independently of the other columns

#### Scenario: Mobile user browses a populated column

- **WHEN** a user opens Pipeline below 1024 CSS pixels
- **THEN** the interface SHALL show one selected column as a readable lead list
- **AND** the column selector SHALL stay on one row and expose the selected column and its count
- **AND** the user SHALL be able to search and load further leads within that column

#### Scenario: User changes a lead’s stage

- **WHEN** a user changes a lead’s stage from a Pipeline card or lead context
- **THEN** the existing accessible stage-change action SHALL remain available without requiring drag-and-drop
- **AND** the card and column counts SHALL reflect the resulting canonical placement

#### Scenario: User changes a Pipeline filter before applying it

- **WHEN** a user edits the source or search filter without applying it
- **THEN** loading more leads SHALL stay disabled until the edited filters are applied
- **AND** every page and live reconciliation SHALL use the same applied filters and result order

### Requirement: CRM responsive surfaces meet navigation and accessibility needs

CRM pages SHALL adapt their structure to compact viewports below 1024 CSS pixels and wide viewports at or above 1024 CSS pixels. At compact widths, Leads and Calls SHALL use card layouts and Pipeline SHALL show one configured column at a time. Wide layouts can use tables and the configured columns in the Pipeline region. The page SHALL fit its viewport. Horizontal scrolling SHALL stay inside the clearly indicated CRM navigation row or Pipeline region. Interactive controls SHALL have a minimum 44 CSS-pixel touch target, visible focus, accessible labels, and status announcements where result counts or asynchronous states change.

#### Scenario: User opens CRM at a supported viewport

- **WHEN** a user opens any CRM screen at 320, 360, 390, 768, or 1440 CSS pixels wide
- **THEN** the layout SHALL retain its hierarchy without horizontal page overflow
- **AND** fixed navigation, safe areas, the virtual keyboard, and the Falco assistant SHALL not obscure active controls or results
- **AND** all CRM navigation destinations SHALL remain reachable

#### Scenario: User navigates the CRM with keyboard or assistive technology

- **WHEN** a user navigates a CRM list, filter, menu, sheet, or dialog without a pointer
- **THEN** controls SHALL have visible focus and accessible names
- **AND** opening and closing an overlay SHALL manage focus and return it to the triggering control
- **AND** status SHALL not be communicated through color alone

#### Scenario: User switches application language

- **WHEN** a user views any changed CRM screen in French or English
- **THEN** all new or modified user-facing strings and states SHALL exist in both locale catalogs
- **AND** no raw translation key or missing-message placeholder SHALL be visible
