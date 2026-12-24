# Clinicly test guide
Start: `./run.sh [--bugs ID,ID|all]` (port 4301). Reset: `./run.sh --reset` or `curl -X POST localhost:4301/__reset`.
Clock: 2026-05-04 (Monday). Password for every user: `Clinicly!2026`.

## Seed at a glance
| User | Role | Detail |
|---|---|---|
| ada | Admin | |
| rita | Reception | |
| grey | Doctor | General practice, fee 80.00 |
| hart | Doctor | Cardiology, fee 150.00 |
| lin | Doctor | Dermatology, fee 120.00 |
| pat | Patient | Basic (30%) |
| paula | Patient | Plus (15%, cap 15.00) |
| peter | Patient | None (100%), 2 no-shows → online booking blocked |
| priya | Patient | Basic |
| quinn | Patient | Plus |
| penny | Patient | Basic |

| # | Patient | Doctor | Date | Time | Status | Note |
|---|---|---|---|---|---|---|
| 1 | pat | grey | 05-04 (today) | 09:00 | Booked | check-in target |
| 2 | penny | grey | 05-04 | 09:30 | Booked | |
| 3 | paula | hart | 05-04 | 10:00 | Checked in | hart completes → Plus invoice |
| 4 | priya | grey | 05-04 | 11:00 | Checked in | grey completes → 24.00 |
| 5 | pat | lin | 05-05 (tomorrow) | 14:00 | Booked | late-cancel fee / 2-day reschedule rule |
| 6 | priya | grey | 05-06 | 10:00 | Cancelled | slot must be free |
| 7 | quinn | lin | 05-07 | 09:30 | Booked | future; quinn's same-time conflict |
| 8 | penny | hart | 05-08 | 11:30 | Booked | |
| 9, 10 | peter | grey, hart | 04-20, 04-27 | | No-show | |
| 11 | quinn | grey | 04-30 | 15:00 | Booked | past → Mark no-show |
| 12 | pat | grey | 04-15 | 09:00 | Completed | |
| 13 | quinn | hart | 04-22 | 13:00 | Completed | invoice #2 15.00 open |
| 14 | paula | grey | 04-10 | 10:00 | Completed | invoice #1 paid |
| 15 | penny | lin | 05-12 | 16:00 | Booked | |
| 16 | priya | lin | 05-11 | 09:00 | Booked | |

Prescriptions: #1 pat Amoxicillin (grey, 0 refills), #2 pat Lisinopril (grey, 2), #3 priya Metformin (grey, 3, issued
2025-10-01, expired 2026-03-30), #4 quinn Atorvastatin (hart, 1, refill #1 Pending), #5 paula Cetirizine (grey, 2).
Invoices: #1 paula 12.00 Paid, #2 quinn 15.00 Open, #3 pat 24.00 with 10.00 paid (14.00 outstanding).

## Stage tables (clean behaviour)
### Booking
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | priya | Book grey 05-06 10:00 | Booked (cancelled #6 freed the slot) | - |
| 2 | pat | Book grey 05-09 (Sat) | - | 422 closed on weekends |
| 3 | pat | Book grey 05-01 (past) / 06-04 (31 days) | - | 422 |
| 4 | quinn | Book grey 05-07 09:30 | - | 422 already have an appointment at that time |
| 5 | pat | Book lin 05-07 09:30 | - | 422 slot already taken |
| 6 | peter | Book anything | - | 422 blocked after 2 no-shows |
| 7 | rita | Book peter with grey 05-12 10:00 | Booked, peter notified | - |

### Cancel and reschedule
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | pat | Cancel #5 (tomorrow) | Cancelled + Late cancellation invoice 25.00 | - |
| 2 | penny | Cancel #8 (05-08) | Cancelled, no fee | - |
| 3 | rita | Cancel #1 (today) | Cancelled, no fee, pat notified | - |
| 4 | pat | Reschedule #5 | - | 422 within 2 days; no form shown |
| 5 | quinn | Reschedule #7 to 05-13 10:00 | moved | - |
| 6 | rita | Reschedule #5 to 05-13 11:00 | moved | - |

### Visit and billing
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | rita | Check in #1 | Checked in | #7 (future) → 422; no button |
| 2 | rita | Mark #11 no-show | No-show, quinn notified | #7 → 422 |
| 3 | hart | Complete #3 with notes | Completed, paula invoice 15.00 (22.50 capped) | no notes → 422 |
| 4 | grey | Complete #4, Lisinopril 1 refill | Completed, priya invoice 24.00, prescription created | - |
| 5 | grey | Open or complete #3 | - | 403 |
| 6 | rita | Pay invoice #2 20.00 | - | 422 cannot exceed 15.00 |
| 7 | rita | Pay invoice #3 14.00 | Paid | - |

### Prescriptions and privacy
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | pat | Request refill #2 | Pending, grey notified | second request → 422 |
| 2 | pat | Request refill #1 (0 left) | - | 422; no button |
| 3 | priya | Request refill #3 (expired) | - | 422 expired on 2026-03-30 |
| 4 | hart | Approve refill #1 (quinn) | Approved, refills 1 → 0 | grey → 403 |
| 5 | pat | Open /appointments/7 | - | 403 |
| 6 | rita | Open /prescriptions | - | 403 |

## Bugs
| ID | Flow | Title | Trigger | Symptom |
|---|---|---|---|---|
| BK01 | booking | A cancelled appointment still blocks its slot | priya books grey 05-06 10:00 | 422 slot taken |
| BK02 | booking | Weekend appointments can be booked | pat books grey 05-09 | Booked on a Saturday |
| BK03 | booking | A patient can be booked with two doctors at the same time | quinn books grey 05-07 09:30 | two Booked at the same time |
| CN01 | cancellation | Late-cancellation fee skipped for tomorrow | pat cancels #5 | no 25.00 invoice |
| RS01 | cancellation | Patients can reschedule within two days | pat reschedules #5 (POST or form) | #5 moved |
| CI01 | visit | Front desk can check in a future appointment | rita POSTs check-in on #7 | #7 Checked in |
| NS01 | booking | No-show booking block is not applied | peter books online | Booked |
| VS01 | visit | A doctor can complete another doctor's visit | grey POSTs complete on #3 | Completed by grey |
| BL01 | billing | Plus plan copay cap is not applied | hart completes #3 | invoice 22.50 |
| BL02 | billing | Overpayment of an invoice is accepted | rita pays #2 20.00 | paid 20.00, outstanding -5.00 |
| RX01 | prescriptions | Refill can be requested with no refills left | pat POSTs refill #1 | Pending; approval → -1 |
| RX02 | prescriptions | Expired prescription can be refilled | priya requests refill #3 | Pending |
| PV01 | privacy | Patients can open other patients' appointments | pat opens /appointments/7 | quinn's page shown |

Full trigger steps, correct behaviour and keywords: `spec/bugs.json`. With RS01 on, the reschedule form is still hidden
for appointments within 2 days; a POST to `/appointments/5/reschedule` (date, time) shows the bug.
