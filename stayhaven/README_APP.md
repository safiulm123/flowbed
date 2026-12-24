# About the app
Stayhaven is a small hotel app. Guests check availability, book rooms (paying a deposit), redeem and earn loyalty
points and cancel under a refund policy; the front desk checks guests in and out, adds extras to the bill and settles
the balance; housekeeping cleans rooms between stays. It is a test bed that exists to score QA tools. Logic bugs can be
switched on, and clean mode has none. The app's clock is fixed at 2026-07-14 (a Tuesday) by default. It runs at
http://localhost:4401.

# Roles
- Admin: can do everything the front desk and housekeeping can, and reads the audit log.
- Front desk: books for any guest, cancels any Confirmed reservation, checks guests in and out, adds extras. Sees all
  reservations.
- Housekeeping: sees rooms and marks Dirty rooms Clean. No reservations.
- Guest: checks availability, books, cancels their own Confirmed reservations, sees only their own reservations and
  their loyalty points.

Seeded users, roles only (password `Stayhaven!2026` for all):
- ada: Admin
- fred: Front desk
- hilda: Housekeeping
- gina, gus, gwen, gil, gemma: Guest (each with a loyalty points balance)

Rooms: 101-104 Standard (sleeps 2, 100.00 a night), 201-203 Deluxe (sleeps 3, 160.00), 301 Suite (sleeps 4, 280.00).

# Pages
Addresses use {id} for a record's number. Every page has the side menu (Dashboard, Reservations and Availability
except for housekeeping, Rooms, Notifications, Audit log for Admin). Guests also see their points in the menu.

- `/` Dashboard. Guest: their upcoming and current stays. Front desk and Admin: occupancy, arrivals today (links
  "Open #<id> to check in"), guests in house. Housekeeping: rooms to clean with "Mark room <number> clean".
- `/rooms` rooms with type, sleeps and nightly rate; staff also see the housekeeping status, and housekeeping/Admin get
  "Mark room <number> clean" on Dirty rooms.
- `/availability` form "Check availability" (check-in, check-out): per room type the rooms free, the nights and the price.
- `/reservations` list (id, guest, room, check-in, check-out, nights, total, status), scoped by role.
- `/reservations/new` form "New reservation": guest (staff only), room type, check-in, check-out, guests, redeem loyalty
  points. Button "Book and pay deposit". Saving goes to the new reservation's page.
- `/reservations/{id}` one reservation: guest, room, dates, status, the bill (each night and its rate, room total,
  long-stay discount, points redeemed, total, deposit paid, extras, balance due or settled, refund). Buttons as allowed:
  "Check in", "Check out and settle <balance>", "Cancel reservation" (shows the refund it would give), and an
  "Add charge" form (charge type, amount) during a stay.
- `/notifications` this user's notifications. `/audit` Audit log (Admin).

# Records and their statuses
- Reservation: Confirmed -> Checked in -> Checked out; Confirmed -> Cancelled.
- Room housekeeping status: Clean | Dirty.
- Guest loyalty points: a whole-number balance.

# Flows
## Book a stay
1. A guest (or the front desk for a guest) chooses a room type, check-in and check-out dates and the number of guests.
2. Check-in is today or later, check-out is after check-in, and a stay is at most 14 nights. The number of guests
   cannot exceed what the room type sleeps.
3. A stay occupies the nights from check-in up to (not including) check-out. A room is free when no Confirmed or
   Checked in reservation for it shares a night, so a new guest can arrive on the day another leaves. The lowest-numbered
   free room of the type is assigned; if none is free the booking is refused.
4. Price: each night costs the room rate, and Friday and Saturday nights cost 20% more. Stays of 7 nights or more get
   10% off the room total. The guest may redeem loyalty points in steps of 100 (100 points = 1.00), never more than
   their balance and at most 50% of the room total after the long-stay discount. Total = room total - long-stay
   discount - points.
5. A deposit of 20% of the total is paid at booking. Status Confirmed, and the guest is notified.

## Cancel
1. A guest cancels their own Confirmed reservation; the front desk can cancel any Confirmed reservation. Checked in,
   Checked out and Cancelled reservations cannot be cancelled.
2. Deposit refund: the whole deposit 7 or more days before check-in, half of it 3 to 6 days before, nothing later.
   Redeemed points are returned.

## Stay
1. The front desk checks in a Confirmed reservation on its check-in date only, and only when its room is Clean.
2. During the stay the front desk adds extras (Minibar, Room service, Parking, Laundry) with a positive amount.
3. Check-out: the balance settled = total + extras - deposit. The room becomes Dirty. The guest earns 1 loyalty point
   per whole 1.00 of the total (room charges after discounts; extras earn nothing) and is notified.
4. Housekeeping (or Admin) marks a Dirty room Clean.

# Rules
- Money has 2 decimals. Permission failures answer 403, state or validation failures answer 422. A refused action
  changes nothing.
- Guests see only their own reservations.
- Every state change writes an audit entry (who, what, record, before/after).

# Do not touch
- `POST /__reset` (no login needed) restores the seed data and wipes everything created.
- `/__truth/*` routes are test-harness endpoints, not part of the business UI.
