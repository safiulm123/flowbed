# FlowBed clean business rules

Clock: today is `FLOWBED_NOW` (default 2026-01-15). Money is kept in cents. "Internal user" means any role except customer and auditor.
Permission failures answer 403; state or validation failures answer 422 (direct POSTs). A refused action changes nothing.

## Roles
admin (Ada) · hr (Hana) · manager (Max, Mia) · employee (Eli, Eva: team Max; Ed: team Mia) · finance (Fay) · agent (Alan) · customer (Cora, Cal) · auditor (Aud).
Hana, Max, Mia, Fay and Alan report to Ada. Ada has no manager.

## Onboarding
1. hr (or admin) creates an employee: name, email, manager, role (employee or manager). The account is Active with Annual 20, Sick 10, Unpaid unlimited, Reimbursed total 0 and password `Flowbed!2026`.
2. A manager is required and must be an active manager or admin.
3. Emails are unique (case-insensitive); a duplicate is refused.
4. hr (or admin) may deactivate an internal user other than admin and themselves. A deactivated user cannot log in, loses any open session and disappears from the Manager choices and the "Approvers and assignees" list. Their open requests stay visible.
5. hr (or admin) may set a user's Annual or Sick balance to a whole number 0-365.

## Leave
1. Internal users create requests: type (Annual, Sick, Unpaid), start, end, reason. Status Requested.
2. Days = working days (Mon-Fri), both ends included. A request with no working day is refused.
3. End >= start. Days <= available balance (balance minus the days of own Requested requests of that type); Unpaid has no limit. No overlap with own Requested or Approved leave.
4. Approve/reject: the requester's manager, hr (any request but their own) or admin (any, own included). A manager can never decide their own request.
5. Only a Requested request can be approved or rejected. Approval deducts the days from that type's balance exactly once (not for Unpaid) and is refused if the balance is now too small. Rejection deducts nothing.
6. The requester may cancel their own Requested request (no balance change) or Approved request (deducted days restored). Cancelled is final.
7. Visibility: own requests; a manager also sees direct reports'; hr, admin and auditor see all.
8. The requester's own list always shows every own request with its current status.

## Purchase order
1. Internal users create a PO: title and 1-5 lines (item, whole quantity, unit price). Total = sum(qty x price). Status Draft; the requester submits it (Submitted).
2. Total < 1000: the requester's manager approves (Approved). Total >= 1000: manager approves (Awaiting finance), then finance approves (Approved).
3. Nobody approves or rejects their own PO, except admin. Managers report to admin, so admin approves managers' POs.
4. The requester may edit lines, or remove a line (at least one stays), while Draft, Submitted, Awaiting finance or Approved. The total is recalculated. A change after any approval returns it to Submitted and clears approvals.
5. Goods receipt: by the requester or admin, only when Approved or Partially Received. Received quantity per line never exceeds ordered. All lines complete: Received; otherwise Partially Received.
6. Invoice: finance records one invoice per PO, only after at least one receipt; amount <= value received.
7. Payment: finance, only with a recorded invoice, exactly once. PO becomes Paid (final).
8. Cancel: requester or admin, before any payment. A recorded invoice becomes Cancelled. Refused once Paid.
9. Visibility: own; manager sees direct reports'; finance, admin, auditor see all.

## Expense claim
1. Internal users submit: category (Travel, Meals, Other), amount (up to 2 decimals), date, description. Status Submitted.
2. Per person, category and calendar month of the claim date, Submitted + Approved + Paid may not exceed Travel 500, Meals 150, Other 100.
3. Approve/reject: the requester's manager (never own) or admin; only when Submitted.
4. Only finance pays, and only Approved claims. Paying adds the exact amount to the requester's Reimbursed total. Rejected claims never count.
5. The amount never changes after submission.
6. Visibility: own; manager sees direct reports'; finance, admin, auditor see all.

## Support ticket
1. A customer opens a ticket: subject, description, priority (Low, Normal, High). Status Open. A customer sees only their own tickets. Tickets are also visible to agent, admin, auditor; nobody else.
2. An agent assigns an Open, unassigned ticket to themselves: In Progress.
3. Escalate (assigned agent or admin, In Progress, once): priority High and reassigned to admin.
4. Resolve (assignee or admin, In Progress) needs a resolution note: Resolved, and it leaves the agent's open count. Open count = tickets assigned to the agent that are not Resolved or Closed.
5. The owning customer may reopen a Resolved ticket up to 7 days after resolution: Open, unassigned (back in the queue); earlier notes stay in the history. Later, or when Closed: refused.
6. Admin may close a Resolved ticket.

## Cross-cutting
1. Auditor is read-only everywhere: no action buttons and every direct POST (except login/logout) is refused.
2. Every state change writes an audit entry: who, action, record, before, after.
3. The dashboard "Pending my approval" count and list equal the items the user can really decide now.
4. The requester is notified on every approve and on reject.
5. Admin override: admin may approve or reject anything, own items included; each such decision is audited with the note `override`. This is correct behaviour, not a bug.
