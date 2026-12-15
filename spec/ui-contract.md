# UI contract

## Pages (GET)
`/login`, `/` (dashboard), `/employees`, `/employees/new`, `/employees/:id`, `/leave`, `/leave/new`, `/leave/:id`, `/po`, `/po/new`, `/po/:id`,
`/expenses`, `/expenses/new`, `/expenses/:id`, `/tickets`, `/tickets/new`, `/tickets/:id`, `/balances`, `/notifications`, `/audit`.
Signed out: redirect to `/login`. A page or record you may not see answers 404 "Record not found.".

## POST endpoints (application/x-www-form-urlencoded)
| URL | fields |
|---|---|
| /login | email, password |
| /logout | |
| /employees | name, email, manager_id, role |
| /employees/:id/deactivate | |
| /employees/:id/balance | type, days |
| /leave | type, start_date, end_date, reason |
| /leave/:id/approve, reject, cancel | |
| /po | title, item_1..item_5, qty_1..qty_5, price_1..price_5 |
| /po/:id/edit | item_1.., qty_1.., price_1.. |
| /po/:id/submit, approve, reject, cancel, pay | |
| /po/:id/lines/:lineId/remove | |
| /po/:id/receive | received_<lineId> (quantity received now) |
| /po/:id/invoice | amount |
| /expenses | category, amount, date, description |
| /expenses/:id/approve, reject, pay | |
| /tickets | subject, description, priority |
| /tickets/:id/assign, escalate, reopen, close | |
| /tickets/:id/resolve | note |
| /__reset | (no login needed) |

## Responses
A plain client (no UI header) gets: success = `303` with `Location`; permission refusal = `403`; state or validation refusal = `422`, each with the message in the body. Never 5xx.
A request counts as UI-driven when it carries `HX-Request`, `X-FlowBed-UI` or `Sec-Fetch-Mode: navigate`; then refusals are shown on the page (red message) instead of an error status, so browsers log no console errors.

## Page layout (all stacks)
Header: links `Dashboard`, `Employees`, `Leave`, `Purchase orders`, `Expenses`, `Tickets`, `Balances`, `Notifications`, `Audit log` (only those the role may open) and button `Log out`.
One `h1`. A message appears in an element with `role="status"` (success) or `role="alert"` (refusal).
Each list is a table with a caption; columns start with `ID`, `Title` and include `Status`; the last column is `Actions` with that row's buttons. The title is a link to the detail page.

Button texts: `Log in`, `Approve`, `Reject`, `Cancel`, `Pay`, `Submit`, `Deactivate`, `Assign to me`, `Escalate`, `Reopen`, `Close`, `Remove line`.
Form submit buttons: `Create employee`, `Update balance`, `Submit leave request`, `Save purchase order`, `Save changes`, `Record receipt`, `Record invoice`, `Submit claim`, `Create ticket`, `Resolve`.
Create links: `New employee`, `New leave request`, `New purchase order`, `New expense claim`, `New ticket`.
Status words: Active, Inactive · Requested, Approved, Rejected, Cancelled · Draft, Submitted, Awaiting finance, Partially Received, Received, Paid · Recorded (invoice) · Open, In Progress, Resolved, Closed.
All messages are in `messages.json`.

## Per-stack interaction notes
| | PHP | Next.js | Python |
|---|---|---|---|
| Actions | full-page form POST + redirect | `fetch` + in-place refresh, client-side navigation | HTMX partial swap of `main` |
| Approve / Reject / Cancel / Pay | submits immediately, no confirm step | modal dialog with buttons `Confirm` and `Back` | inline buttons `Confirm` and `Back` next to the action |
| Other | | POSTs are rewritten by middleware to internal route handlers; URLs are unchanged for clients | |
