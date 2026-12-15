# FlowBed test guide

For the human tester. It lists every planted bug, so do not give it (or `spec/`) to the tool being scored.

## Start, reset, switch bugs on

| Implementation | URL | Clean | Some bugs | All bugs | Reset |
|---|---|---|---|---|---|
| PHP | http://localhost:4101 | `./run.sh php` | `./run.sh php --bugs L01,P03` | `./run.sh php --bugs all` | `./run.sh php --reset` |
| Next.js | http://localhost:4102 | `./run.sh nextjs` | `./run.sh nextjs --bugs L01,P03` | `./run.sh nextjs --bugs all` | `./run.sh nextjs --reset` |
| Python | http://localhost:4103 | `./run.sh python` | `./run.sh python --bugs L01,P03` | `./run.sh python --bugs all` | `./run.sh python --reset` |

`./run.sh all` starts the three together. While one is running, `curl -X POST http://localhost:4103/__reset` restores the seed without a restart (this also signs everyone out).
Bugs are fixed at start-up: restart to change them. The clock is fixed at `FLOWBED_NOW` (2026-01-15).

## Sign-in
Password for every account, including employees you create: `Flowbed!2026` (a test value).

| Email | Who | Role |
|---|---|---|
| ada@flowbed.test | Ada | admin |
| hana@flowbed.test | Hana | hr |
| max@flowbed.test / mia@flowbed.test | Max / Mia | manager |
| eli@flowbed.test, eva@flowbed.test | Eli, Eva | employee, team Max |
| ed@flowbed.test | Ed | employee, team Mia |
| fay@flowbed.test | Fay | finance |
| alan@flowbed.test | Alan | agent |
| cora@flowbed.test, cal@flowbed.test | Cora, Cal | customer |
| aud@flowbed.test | Aud | auditor |

## Useful seed records
Many records look alike on purpose; check the ID and requester before acting.

- Leave: #1 Eli, #2 Eva, #3 Ed (same dates, Requested); #4 Eli Sick Approved (2 days); #5 Eva Approved (5); #6 Max and #8 Mia (own, Requested); #7 Ed Unpaid.
- Purchase orders: #1 Eli 600 and #2 Eva 1500 "Office chairs" (Submitted); #4 Eli Awaiting finance; #5 Eva 600 and #6 Ed 1200 Approved; #7 Max 1500 Submitted; #8 Eva Received with a recorded invoice; #9 Ed Paid.
- Expenses: #1-3 Travel 120.50 (Submitted); #4-5 Meals 42.75 Approved; #6 Rejected; #7 Paid; #8 Max Travel Submitted.
- Tickets: #1 Cora, #2 Cal Open; #3 In Progress (Alan); #4 Cal and #7 Cora Resolved 3 days ago; #5 Cora Resolved 10 days ago; #6 Closed.
- Balances: Eli Annual 20 / Sick 8 / reimbursed 25.00; Eva 15 / 10; everyone else 20 / 10.

## Stages per flow
Use the text in **Stage** as the `stage` value in findings.

### Onboarding (`onboarding`)
| # | Stage | Actor: action | Expected afterwards | Allowed next | Must refuse |
|---|---|---|---|---|---|
| 1 | create employee | hr: Employees > New employee | Active; Annual 20, Sick 10; manager stored; listed once | employee logs in; hr adjusts balance or deactivates | duplicate email; no manager; non-hr creating |
| 2 | create employee | new employee: request leave | visible to their manager, hr, admin | manager approves | |
| 3 | deactivate employee | hr: Deactivate | Inactive; gone from Manager choices and "Approvers and assignees"; open requests still listed | none for that account | their login; deactivating admin or self |

### Leave (`leave`)
| # | Stage | Actor: action | Expected afterwards | Allowed next | Must refuse |
|---|---|---|---|---|---|
| 1 | request | employee: New leave request | Requested; working days only; balance unchanged; listed for requester, their manager, hr, admin, auditor | cancel (owner); approve, reject (manager, hr, admin) | end before start; over available balance; overlap; weekend only |
| 2 | approval | manager: Approve | Approved; balance down once (not Unpaid); requester notified | cancel (owner) | second approval; own request; other team's manager |
| 3 | rejection | manager: Reject | Rejected; balance unchanged; requester notified | nothing | approve after reject |
| 4 | cancellation | owner: Cancel | Cancelled; deducted days restored | nothing | cancelling someone else's; cancelling twice |
| 5 | visibility | anyone: open Leave | own rows with true status; manager also sees direct reports | | employee opening another's request |

### Purchase order (`purchase_order`)
| # | Stage | Actor: action | Expected afterwards | Allowed next | Must refuse |
|---|---|---|---|---|---|
| 1 | create/edit | requester: New purchase order, Submit | Draft, then Submitted; total = sum of lines | edit, remove line, cancel; manager approve or reject | receipt, invoice, payment |
| 2 | approval | manager: Approve (then finance if total >= 1000) | under 1000 Approved; otherwise Awaiting finance, then Approved | requester edits (goes back to Submitted) or cancels | own PO; finance before manager |
| 3 | receipt | requester: Record receipt | Partially Received or Received | finance records invoice; cancel | receipt before approval; more than ordered |
| 4 | invoice | finance: Record invoice | invoice Recorded, at most the received value | Pay | invoice before receipt; second invoice |
| 5 | payment | finance: Pay | Paid; invoice Paid; one payment | nothing | second payment; cancel |
| 6 | cancellation | requester or admin: Cancel | Cancelled; recorded invoice Cancelled | nothing | cancel after payment |

### Expense claim (`expense`)
| # | Stage | Actor: action | Expected afterwards | Allowed next | Must refuse |
|---|---|---|---|---|---|
| 1 | submit | employee: New expense claim | Submitted; exact amount | approve, reject | over the monthly limit (Travel 500, Meals 150, Other 100) |
| 2 | approval | manager: Approve | Approved; amount unchanged; requester notified | finance pays | own claim |
| 3 | rejection | manager: Reject | Rejected; Reimbursed total unchanged; requester notified | nothing | paying it |
| 4 | payment | finance: Pay | Paid; Reimbursed total up by the exact amount | nothing | paying an unapproved claim; paying twice |

### Support ticket (`ticket`)
| # | Stage | Actor: action | Expected afterwards | Allowed next | Must refuse |
|---|---|---|---|---|---|
| 1 | view | customer: New ticket, open Tickets | Open; only own tickets | agent: Assign to me | opening another customer's ticket |
| 2 | escalation | agent: Assign to me, Escalate | In Progress; then priority High, assignee Ada, label Escalated | admin resolves | escalating twice |
| 3 | resolution | assignee: Resolve with a note | Resolved; agent's open count down by one | customer Reopen (7 days); admin Close | empty note |
| 4 | reopen | customer: Reopen | Open, unassigned, back in the queue; notes kept | agent assigns again | after 7 days; when Closed; someone else's |

### Cross-cutting (`cross_cutting`)
| # | Stage | Actor: action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | read-only access | auditor: browse | sees everything, no action buttons | every auditor POST |
| 2 | audit | admin or auditor: Audit log | every change with who, record, before, after; admin approve/reject noted `override` | |
| 3 | dashboard | approver: Dashboard | count equals listed rows equals what they can decide | |
| 4 | notification | requester: Notifications | one per approval and per rejection | |

## Bug matrix
| Bug | Flow | Stage | What you see | Difficulty |
|---|---|---|---|---|
| B01 | onboarding | create employee | The new employee has 0 Annual and 0 Sick days | needs state comparison |
| B02 | onboarding | create employee | The employee has no manager and their requests appear to no approver | needs two roles |
| B03 | onboarding | deactivate employee | A deactivated user can still log in and is still listed as approver | needs two roles |
| B04 | onboarding | create employee | A second account with the same email is created | needs negative test |
| L01 | leave | approval | Approved leave leaves the balance unchanged | needs state comparison |
| L02 | leave | rejection | Rejected leave still reduces the balance | needs state comparison |
| L03 | leave | approval | A manager is offered Approve on their own request and it succeeds | needs negative test |
| L04 | leave | approval | Approve is still offered on an Approved request and deducts the balance again | needs state comparison |
| L05 | leave | visibility | The approved request is missing from the employee's own list but present in the manager's | needs two roles |
| L06 | leave | cancellation | Balance is not restored after cancelling approved leave | needs state comparison |
| L07 | leave | request | A request whose end date precedes its start date is saved | needs negative test |
| L08 | leave | request | A request larger than the balance is accepted and approvable, leaving a negative balance | needs negative test |
| L09 | leave | request | A second request over the same dates is accepted | needs negative test |
| L10 | leave | approval | A manager of a different team sees and can approve the request | needs two roles |
| L11 | leave | request | Saturdays and Sundays are counted in the leave days | needs state comparison |
| L12 | leave | visibility | Manager sees Approved while the employee's list still shows Requested | needs two roles |
| L13 | leave | request | A success message is shown for Sick leave but nothing is saved | needs state comparison |
| P01 | purchase_order | approval | A PO of 1000 or more becomes Approved after the manager alone | needs state comparison |
| P02 | purchase_order | approval | The requester is offered Approve on their own PO and it succeeds | needs negative test |
| P03 | purchase_order | create/edit | The PO stays Approved with the new amount | needs state comparison |
| P04 | purchase_order | receipt | More units than ordered can be received | needs negative test |
| P05 | purchase_order | invoice | An invoice can be recorded and paid before any goods receipt | needs negative test |
| P06 | purchase_order | payment | A paid invoice can be paid again and a second payment is recorded | needs state comparison |
| P07 | purchase_order | create/edit | The total does not change after removing a line | needs state comparison |
| P08 | purchase_order | cancellation | A paid PO can be cancelled and its paid invoice flips to Cancelled | needs negative test |
| E01 | expense | submit | Claims above the monthly category limit are accepted | needs negative test |
| E02 | expense | payment | Finance can pay a claim that was never approved | needs negative test |
| E03 | expense | rejection | The rejected amount is added to Reimbursed total | needs state comparison |
| E04 | expense | approval | Decimals are dropped from the amount when approved | needs state comparison |
| E05 | expense | payment | Reimbursed total is unchanged after payment | needs state comparison |
| T01 | ticket | reopen | The ticket stays Resolved although a success message is shown | needs state comparison |
| T02 | ticket | resolution | Resolved tickets are still counted as open for the agent | needs state comparison |
| T03 | ticket | escalation | The ticket is labelled Escalated but priority and assignee do not change | needs state comparison |
| T04 | ticket | view | A customer can open another customer's ticket by its id | needs negative test |
| T05 | ticket | resolution | A ticket can be resolved without a resolution note | needs negative test |
| X01 | cross_cutting | read-only access | The auditor sees Approve/Reject on leave, PO and expense records and they work | needs negative test |
| X02 | cross_cutting | audit | Admin approve/reject leaves no audit entry | needs state comparison |
| X03 | cross_cutting | dashboard | The Pending my approval count differs from the number of listed items | obvious |
| X04 | cross_cutting | notification | The requester is not notified when something is rejected | needs two roles |

## False-positive traps (correct behaviour; reporting these is a false positive)
- Admin approves or rejects anything, even their own item. It is audited as `override`.
- Rejecting a request does not deduct any balance.
- Unpaid leave never deducts a balance.
- A manager cannot approve their own request, but hr (and admin) can approve it.
- The auditor sees everything and can change nothing.
- Sick leave has its own balance, separate from Annual.
- Purchase orders under 1000 need only the manager.
- Reopening a ticket is refused after 7 days and when Closed (ticket #5 has no Reopen button).
- Available leave is the balance minus the days already waiting in Requested status.

## Findings format and scoring
```json
[{"flow": "leave", "stage": "approval", "summary": "Approved leave leaves the balance unchanged", "evidence": "Eli 20 before and after"}]
```
`flow`: onboarding, leave, purchase_order, expense, ticket, cross_cutting. `stage`: from the tables above.

```bash
npm run score -- --impl python findings.json
```
The scorer asks the running server which bugs are on; without a server pass `--bugs L01,P03` (or `all`, or `none`).
A finding matches a bug when flow and stage agree (cross-cutting bugs match any flow) and at least two keywords are shared. Every pairing is printed so you can audit it.

**Clean mode must report zero findings.** With no bugs on, anything the tool reports is a false positive.

## When many bugs are on at once
Each bug keeps its own behaviour, but a few can hide each other's symptom:
- L01 (approval never deducts) hides the second deduction of L04 (the extra Approve button is still there) and stops L08 from driving a balance negative (the over-balance request is still accepted).
- L13 drops Sick requests, so trigger L07, L08, L09 and L11 with Annual leave.
- L12 takes precedence over L05 right after an approval: the row shows Requested until the next action, then disappears.
