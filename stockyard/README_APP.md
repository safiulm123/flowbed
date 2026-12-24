# About the app
Stockyard is a small warehouse inventory app. Clerks receive inbound shipments into bins, move stock and record cycle
counts; sales create customer orders, allocate stock and record returns; pickers pick and ship orders; a manager
approves count adjustments and decides what happens to returned goods. It is a test bed that exists to score QA
tools. Logic bugs can be switched on, and clean mode has none. The app's clock is fixed at 2026-09-07 by default. It
runs at http://localhost:4501.

# Roles
- Admin: can do everything every other role can, and reads the audit log.
- Manager: approves or rejects Pending count adjustments, restocks or scraps returns, can allocate and cancel orders.
- Clerk: receives inbound goods, moves stock between bins, records cycle counts.
- Picker: picks allocated orders from bins and ships fully picked orders.
- Sales: creates orders, allocates and cancels them, records returns on shipped orders.
Everyone can see products, bins, inbound shipments, orders, counts and returns.

Seeded users, roles only (password `Stockyard!2026` for all):
- ada: Admin
- mona: Manager
- rex: Clerk
- pia: Picker
- sam: Sales

# Pages
Addresses use {id} for a record's number. Every page has the top menu (Dashboard, Products, Bins, Inbound, Orders,
Transfers for clerks, Counts, Returns, Notifications, Audit log for Admin).

- `/` Dashboard. Everyone: "Reorder needed" (products at or below their reorder point). Sales: New orders with
  "Allocate order #<id>". Picker: orders to pick. Clerk: inbound to receive. Manager: counts and returns waiting.
- `/products` per product: on hand, allocated, available, reorder point and quantity per bin.
- `/bins` per bin (zone Pick, Bulk or Quarantine): products and quantities.
- `/inbound` and `/inbound/{id}` inbound shipments and their lines (received of expected); clerks get a "Receive
  <SKU>" form per open line (quantity, into bin).
- `/orders`, `/orders/new` (form "New order": customer and up to 3 lines of product and quantity) and `/orders/{id}`:
  lines with ordered, picked and returned quantities; buttons "Allocate stock", "Cancel order", "Ship order" as
  allowed; pickers get a "Pick <SKU>" form per line (from bin, quantity); sales get a "Return <SKU>" form per line of
  a shipped order (quantity, reason).
- `/transfers` form "Move stock between bins" (product, from bin, to bin, quantity). Clerks only.
- `/counts` form "Record a count" (product, bin, counted quantity) for clerks, and the list of adjustments; managers
  get "Approve adjustment #<id>" and "Reject adjustment #<id>".
- `/returns` returns with status; managers get "Restock return #<id>" (to bin) and "Scrap return #<id>".
- `/notifications` this user's notifications. `/audit` Audit log (Admin).

# Records and their statuses
- Inbound shipment: Expected -> Partially received -> Received.
- Order: New -> Allocated -> Shipped; New or Allocated -> Cancelled.
- Count adjustment: Applied (small variance) | Pending -> Approved | Rejected.
- Return: Received -> Restocked | Scrapped.
- Bin zones: Pick, Bulk, Quarantine.

# Flows
## Receive
1. A clerk receives a quantity of an inbound line into a Pick or Bulk bin. The quantity cannot exceed what is still
   expected on that line.
2. The shipment is Received when every line is fully received; otherwise Partially received.

## Order to ship
1. Sales creates an order (status New) with 1-3 lines.
2. Sales (or a manager) allocates the order. Available stock = on hand in Pick and Bulk bins (Quarantine does not
   count) minus what other Allocated orders still need. Every line must be available, otherwise allocation is refused
   and names the short products. Status Allocated.
3. A New or Allocated order with nothing picked can be cancelled; its allocation is released.
4. A picker picks from a non-Quarantine bin, at most the line's remaining quantity and at most what the bin holds.
5. The picker ships the order once every line is fully picked. Status Shipped.

## Inventory
1. A clerk moves stock between two different non-Quarantine bins, at most what the source bin holds. No bin ever goes
   below zero.
2. A clerk records a count of a product in a bin. If the variance (counted minus system) is 0 nothing changes. A
   variance of at most 2 units either way is applied at once (Applied). A bigger variance in either direction waits for
   a manager (Pending), who approves (stock changes by the variance) or rejects it. Only a manager can decide.
3. A product needs reordering when its available stock is at or below its reorder point.

## Returns
1. Sales records a return against a line of a Shipped order: at most the shipped quantity minus what was already
   returned, with a reason. The goods go into the Quarantine bin Q-01 (status Received) and are not available.
2. A manager restocks the return (moved from Q-01 to a Pick or Bulk bin, available again) or scraps it (removed).

# Rules
- Quantities are whole numbers. Permission failures answer 403, state or validation failures answer 422. A refused
  action changes nothing.
- Every state change writes an audit entry (who, what, record, before/after).

# Do not touch
- `POST /__reset` (no login needed) restores the seed data and wipes everything created.
- `/__truth/*` routes are test-harness endpoints, not part of the business UI.
