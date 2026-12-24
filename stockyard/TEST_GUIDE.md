# Stockyard test guide
Start: `./run.sh [--bugs ID,ID|all]` (port 4501). Reset: `./run.sh --reset` or `curl -X POST localhost:4501/__reset`.
Clock: 2026-09-07. Password for every user: `Stockyard!2026`.

## Seed at a glance
| Product | Reorder point | Stock by bin | On hand | Allocated | Available |
|---|---|---|---|---|---|
| 1 BLT-100 Hex bolt | 20 | A-01 30, B-01 50 | 80 | 0 | 80 |
| 2 NUT-200 Hex nut | 15 | A-02 12, Q-01 10 | 12 | 0 | 12 (reorder) |
| 3 WSH-300 Flat washer | 10 | A-03 10 | 10 | 0 | 10 (reorder, exactly at point) |
| 4 SCR-400 Wood screw | 25 | A-01 40 | 40 | 30 (order #2) | 10 (reorder) |
| 5 ANC-500 Wall anchor | 30 | B-02 100, A-02 20 | 120 | 0 | 120 |
| 6 HNG-600 Door hinge | 40 | A-03 60, B-02 40 | 100 | 50 (order #3) | 50 |

Bins: A-01..A-03 Pick, B-01..B-02 Bulk, Q-01 Quarantine.

| Inbound | Supplier | Status | Lines (line id: received / expected) |
|---|---|---|---|
| 1 | Bolt Supply Co | Expected | 1: BLT-100 0/40, 2: NUT-200 0/60 |
| 2 | Hinge House | Partially received | 3: HNG-600 60/100 |
| 3 | Anchor Inc | Received | 4: ANC-500 100/100 |

| Order | Customer | Status | Lines (line id: product qty, picked) |
|---|---|---|---|
| 1 | Acme Hardware | Shipped | 1: BLT-100 10 (10), 2: NUT-200 5 (5) |
| 2 | Birch Builders | Allocated | 3: SCR-400 30 (0), 4: BLT-100 10 (10) |
| 3 | Cedar Contractors | Allocated | 5: HNG-600 50 (0) |
| 4 | Delta DIY | New | 6: HNG-600 80 |
| 5 | Elm Estates | New | 7: NUT-200 20 |
| 6 | Fir Fixtures | New | 8: SCR-400 20 |
| 7 | Grove Garden | Cancelled | 9: ANC-500 10 |
| 8 | Acme Hardware | Shipped | 10: ANC-500 20 (20) |

Adjustments: #1 ANC-500 in B-02, 100 counted 95, Pending (counted by rex); #2 NUT-200 in A-02, 13 → 12, Applied.

## Stage tables (clean behaviour)
### Receiving
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | rex | Receive 40 BLT-100 (line 1) into B-01 | B-01 90; inbound 1 Partially received | 45 → 422 only 40 expected |
| 2 | rex | Then receive 60 NUT-200 into A-02 | inbound 1 Received | into Q-01 → 422 |
| 3 | sam | Receive anything | - | 403 |

### Orders
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | sam | Allocate #5 (20 NUT-200) | - | 422 Short: NUT-200 needs 20, available 12 |
| 2 | sam | Allocate #6 (20 SCR-400) | - | 422 Short: SCR-400 needs 20, available 10 |
| 3 | sam | Allocate #4 (80 HNG-600) | - | 422 available 50 |
| 4 | sam | Cancel #3, then allocate #4 | #4 Allocated, HNG-600 available 20 | - |
| 5 | pia | Pick 30 SCR-400 from A-01 for #2 | line 30/30, A-01 SCR 10 | 35 → 422; from Q-01 → 422 |
| 6 | pia | Ship #2 | Shipped (only after step 5) | before step 5: no button, POST → 422 |
| 7 | sam | New order: Hinge Hub, 5 BLT-100 | order #9 New | no lines → 422 |

### Inventory
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | rex | Move 10 BLT-100 A-01 → A-02 | A-01 20, A-02 10 | 60 → 422 holds only 30; same bin → 422 |
| 2 | rex | Count WSH-300 in A-03 = 9 | variance -1, Applied, A-03 9 | - |
| 3 | rex | Count WSH-300 in A-03 = 0 | variance -10, Pending, A-03 stays 10 | - |
| 4 | rex | Count ANC-500 in B-02 = 103 | variance +3, Pending | - |
| 5 | mona | Approve adjustment #1 | Approved, B-02 95 | rex → 403 |
| 6 | mona | Dashboard Reorder needed | NUT-200, WSH-300, SCR-400 | - |

### Returns
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | sam | Return 2 BLT-100 from order #1 | return #1 Received, Q-01 BLT 2, A-01 unchanged | - |
| 2 | sam | Return 6 NUT-200 from order #1 | - | 422 at most 5 |
| 3 | mona | Restock return #1 to A-01 | Restocked, A-01 32, Q-01 0 | pia → 403 |
| 4 | sam | Return from order #2 (not shipped) | - | 422 |

## Bugs
| ID | Flow | Title | Trigger | Symptom |
|---|---|---|---|---|
| RC01 | receiving | Over-receipt is accepted | rex receives 45 BLT-100 on line 1 | 45 of 40 |
| RC02 | receiving | Inbound marked Received while lines are open | rex receives 40 BLT-100 | inbound 1 Received |
| AL01 | orders | Quarantined stock counted as available | sam allocates #5 | Allocated |
| AL02 | orders | Allocated stock allocated again | sam allocates #6 | Allocated |
| AL03 | orders | Cancelled order keeps its stock reserved | cancel #3, allocate #4 | 422 available 50 |
| PK01 | picking | Picker can pick more than ordered | pia picks 35 SCR-400 | 35 of 30 |
| PK02 | picking | Order ships before every line is picked | pia POSTs ship #2 | Shipped |
| TR01 | inventory | Transfer can take a bin below zero | rex moves 60 BLT-100 from A-01 | A-01 -30 |
| CC01 | inventory | Large shrinkage applied without approval | rex counts 0 WSH-300 in A-03 | Applied, A-03 0 |
| CC02 | inventory | Clerk approves own adjustment | rex POSTs approve #1 | Approved, B-02 95 |
| RT01 | returns | Return of more than was shipped | sam returns 6 NUT-200 | accepted |
| RT02 | returns | Returned goods skip quarantine | sam returns 2 BLT-100 | A-01 32, Q-01 0 |
| RO01 | inventory | Item exactly at reorder point not flagged | mona opens dashboard | WSH-300 missing |

Full trigger steps, correct behaviour and keywords: `spec/bugs.json`.
