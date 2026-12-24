# Stayhaven test guide
Start: `./run.sh [--bugs ID,ID|all]` (port 4401). Reset: `./run.sh --reset` or `curl -X POST localhost:4401/__reset`.
Clock: 2026-07-14 (Tuesday). Password for every user: `Stayhaven!2026`.

## Seed at a glance
Guests and points: gina 2500, gus 800, gwen 0, gil 6000, gemma 1200.

| Room | Type | Sleeps | Rate | Status |
|---|---|---|---|---|
| 101, 103, 104 | Standard | 2 | 100.00 | Clean |
| 102 | Standard | 2 | 100.00 | Dirty |
| 201, 202 | Deluxe | 3 | 160.00 | Clean |
| 203 | Deluxe | 3 | 160.00 | Dirty (gil left this morning) |
| 301 | Suite | 4 | 280.00 | Clean (gil in house) |

| # | Guest | Room | Stay | Status | Money |
|---|---|---|---|---|---|
| 1 | gil | 301 Suite | 07-12 → 07-18 | Checked in | total 1736.00, deposit 347.20, extras 82.50 → balance 1471.30 |
| 2 | gwen | 301 Suite | 07-20 → 07-23 | Confirmed | 840.00, deposit 168.00 |
| 3 | gina | 102 Standard | 07-14 → 07-16 | Confirmed (arrives today, room Dirty) | 200.00, deposit 40.00 |
| 4 | gus | 201 Deluxe | 07-14 → 07-17 | Confirmed (arrives today, room Clean) | 480.00, deposit 96.00 |
| 5 | gemma | 101 Standard | 07-21 → 07-24 | Confirmed (7 days away) | 300.00, deposit 60.00 |
| 6 | gus | 202 Deluxe | 07-16 → 07-19 | Confirmed (2 days away) | 544.00 (Fri, Sat +20%), deposit 108.80 |
| 7 | gina | 103 Standard | 07-10 → 07-12 | Checked out | 240.00 |
| 8 | gil | 203 Deluxe | 07-13 → 07-14 | Checked out | 160.00 |
| 9 | gemma | 104 Standard | 07-25 → 07-28 | Cancelled | refunded 64.00 |

## Stage tables (clean behaviour)
### Booking and pricing
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | gina | Book Suite 07-18 → 07-20 | Confirmed in 301 (arrives the day gil leaves) | - |
| 2 | gina | Book Suite 07-19 → 07-24 | - | 422 No Suite room is free (gwen 07-20 → 07-23) |
| 3 | gwen | Book Standard 07-27 → 07-29, 3 guests | - | 422 sleeps at most 2 |
| 4 | gwen | Book Standard 07-16 → 07-18 | room total 220.00 (Thu 100 + Fri 120), deposit 44.00 | - |
| 5 | gwen | Book Standard 07-27 → 08-03 (7 nights) | 740.00 - 74.00 = 666.00 | - |
| 6 | gus | Redeem 1000 points (has 800) | - | 422 only 800 points |
| 7 | gil | Book Suite 07-24 → 07-26 redeeming 3000 | room total 672.00 (Fri, Sat) - 30.00 = 642.00, gil 3000 points | redeem 50 → 422 steps of 100 |
| 8 | gina | Book Standard 07-01 / 07-14 → 07-30 | - | 422 past / at most 14 nights |

### Cancel
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | gemma | Cancel #5 (7 days) | Cancelled, refund 60.00 | - |
| 2 | gus | Cancel #6 (2 days) | Cancelled, refund 0.00 | - |
| 3 | gwen | Cancel #2 (6 days) | Cancelled, refund 84.00 | - |
| 4 | gil | Cancel #1 (in house, POST) | - | 422 only Confirmed; no button |
| 5 | gus | Cancel #2 (gwen's) | - | 403 |

### Stay
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | fred | Check in #4 | Checked in | #2 (not today) → 422 |
| 2 | fred | Check in #3 | - | 422 room 102 Dirty; no button |
| 3 | hilda | Mark room 102 clean, then fred checks in #3 | Checked in | - |
| 4 | fred | Add Minibar 12.00 to #1 | extras 94.50 | 0 or -5 → 422; to #2 → 422 |
| 5 | fred | Check out #1 | balance 1471.30, room 301 Dirty, gil +1736 points (7736) | - |
| 6 | gus | Open /reservations/2 | - | 403 |

## Bugs
| ID | Flow | Title | Trigger | Symptom |
|---|---|---|---|---|
| AV01 | booking | Arrival on another guest's departure day is refused | gina books Suite 07-18 → 07-20 | 422 no Suite free |
| AV02 | booking | A stay that surrounds another one is double-booked | gina books Suite 07-19 → 07-24 | Confirmed in 301 over gwen |
| CP01 | booking | Room capacity is not enforced | 3 guests in a Standard | Confirmed |
| PR01 | pricing | Weekend surcharge applied to the wrong nights | Standard Thu 07-16 → Sat 07-18 | 240.00 (nights Fri, Sat) |
| PR02 | pricing | 7-night stay misses the long-stay discount | Standard 07-27 → 08-03 | 740.00, no discount |
| CX01 | cancellation | Exactly 7 days refunds half | gemma cancels #5 | refund 30.00 |
| CX02 | cancellation | An in-house stay can be cancelled | gil POSTs cancel on #1 | #1 Cancelled |
| CI01 | stay | Guest checked into a dirty room | fred checks in #3 | Checked in to Dirty 102 |
| CO01 | stay | Check-out balance ignores the deposit | fred checks out #1 | 1818.50 |
| LY01 | loyalty | Points earned on extras | check out #1 | 1818 points |
| LY02 | loyalty | More points redeemed than the guest has | gus redeems 1000 | gus at -200 |
| HK01 | stay | Room stays Clean after check-out | check out #1, hilda opens dashboard | 301 Clean, not listed |
| PV01 | privacy | Guests can open other guests' reservations | gus opens /reservations/2 | gwen's page |

Full trigger steps, correct behaviour and keywords: `spec/bugs.json`.
