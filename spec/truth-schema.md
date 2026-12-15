# Truth dump

`GET /__truth/state?token=<FLOWBED_TRUTH_TOKEN>` returns one compact UTF-8 JSON object (no spaces, no trailing newline,
`/` and non-ASCII not escaped). Keys are the tables below in this order; each value is an array of rows sorted by `id`;
each row has exactly these keys in this order. Money is integer cents, booleans are 0/1, missing values are `null`.
Timestamps are `<FLOWBED_NOW>T09:00:00Z`. Passwords, sessions and internal tables are never included.
The machine-readable list is `truth-tables.json`, which all implementations read.

- `users`: id, name, email, role, manager_id, active
- `balances`: id, user_id, annual, sick, reimbursed_cents
- `leave_requests`: id, user_id, type, start_date, end_date, days, deducted_days, reason, status, decided_by, created_at
- `purchase_orders`: id, user_id, title, total_cents, status, manager_approved_by, finance_approved_by, created_at
- `po_lines`: id, po_id, item, qty, price_cents, received_qty
- `invoices`: id, po_id, amount_cents, status, created_at
- `payments`: id, kind, ref_id, amount_cents, paid_by, created_at
- `expense_claims`: id, user_id, category, amount_cents, expense_date, description, status, decided_by, created_at
- `tickets`: id, customer_id, assignee_id, subject, description, priority, escalated, status, resolved_at, created_at
- `ticket_notes`: id, ticket_id, user_id, kind, body, created_at
- `notifications`: id, user_id, message, created_at
- `audit_log`: id, actor_id, action, entity, record_id, before_value, after_value, note, created_at

`GET /__truth/bugs?token=...` returns `{"bugs":["L01",...]}` (sorted). A wrong or missing token gives 403.
