# About the app
Clinicly is a small outpatient clinic app. Patients book, reschedule and cancel appointments with doctors; the front
desk checks patients in, marks no-shows and takes payments; doctors see their checked-in patients, write visit notes
and prescriptions, and decide refill requests. It is a test bed that exists to score QA tools. Logic bugs can be
switched on, and clean mode has none. The app's clock is fixed at 2026-05-04 (a Monday) by default. It runs at
http://localhost:4301.

# Roles
- Admin: can do everything the front desk can, and reads the audit log and all prescriptions. Cannot complete visits.
- Reception (front desk): books appointments for any patient, cancels or reschedules any Booked appointment (never
  charged a fee), checks in today's appointments, marks past Booked appointments as no-show, records payments. Sees
  all appointments and invoices. Cannot see prescriptions or visit notes.
- Doctor: sees only their own appointments and patients' visit pages, completes visits of their own checked-in
  patients (notes, optional prescription), approves or denies refill requests for prescriptions they wrote. No billing.
- Patient: books, cancels and reschedules their own appointments, requests refills of their own prescriptions, sees
  only their own appointments, prescriptions and invoices.

Seeded users, roles only (password `Clinicly!2026` for all):
- ada: Admin
- rita: Reception
- grey: Doctor, General practice, visit fee 80.00
- hart: Doctor, Cardiology, visit fee 150.00
- lin: Doctor, Dermatology, visit fee 120.00
- pat, paula, peter, priya, quinn, penny: Patient (each has an insurance plan: None, Basic or Plus)

# Pages
Addresses use {id} for a record's number. Every page has the top menu (Dashboard, Appointments, Schedule,
Prescriptions except for reception, Invoices except for doctors, Notifications, Audit log for Admin).

- `/` Dashboard. Patient: upcoming appointments, open invoices, a notice when online booking is blocked. Doctor:
  waiting room (their checked-in patients), today's appointments, refill requests to decide. Reception and Admin:
  today's appointments with "Check in <patient>" buttons, past appointments still Booked with "Mark no-show".
- `/appointments` list, one row per appointment (id, date, time, patient, doctor, reason, status), scoped by role.
- `/appointments/new` form "New appointment": patient (reception/admin only), doctor, date, time (09:00-16:30 every
  30 minutes), reason for visit. Saving goes to the new appointment's page.
- `/appointments/{id}` one appointment: patient and plan, doctor and fee, date, time, reason, status, visit notes.
  Buttons as allowed: "Check in", "Mark no-show", "Cancel appointment", a "Reschedule" form (new date, new time) and,
  for the appointment's doctor, a "Complete visit" form (visit notes, prescription drug, refills 0-3).
- `/schedule?date=` every doctor's slots for a date, each "free" (links to New appointment) or "taken".
- `/prescriptions` prescriptions (drug, patient, doctor, issued, expires, refills left, last request); patients get
  "Request refill of <drug>"; doctors get the refill requests with "Approve refill for <patient>" and "Deny refill for <patient>".
- `/invoices` and `/invoices/{id}` invoices (kind, amount, paid, outstanding, status); reception/admin get a
  "Record payment" form (amount) on an Open invoice.
- `/notifications` this user's notifications. `/audit` Audit log (Admin).

# Records and their statuses
- Appointment: Booked -> Checked in -> Completed; Booked -> Cancelled; Booked -> No-show. Reschedule keeps it Booked.
- Prescription: refills left (0-3), issued date, expiry 180 days after issue.
- Refill request: Pending -> Approved | Denied.
- Invoice: Open -> Paid. Kinds: Visit, Late cancellation.

# Flows
## Book an appointment
1. A patient (for themselves) or the front desk (for any patient) chooses a doctor, date, time and reason (status Booked).
2. The date must be a weekday, not in the past and at most 30 days ahead. The time is one of the half-hour slots
   from 09:00 to 16:30.
3. A doctor's slot is taken by any appointment in it that is not Cancelled. A cancelled appointment frees its slot.
4. A patient cannot hold two Booked or Checked in appointments at the same date and time, with any doctors.
5. A patient with 2 or more no-shows cannot book online; the front desk can still book for them.

## Cancel or reschedule
1. A patient cancels their own Booked appointment; the front desk can cancel any Booked appointment.
2. When a patient cancels an appointment dated today or tomorrow, a Late cancellation invoice of 25.00 is created.
   Cancelling earlier, or a cancellation by the front desk, is free (the patient is notified of a clinic cancellation).
3. A patient can reschedule their own Booked appointment only when it is at least 2 days away (not today or
   tomorrow). The front desk can reschedule any Booked appointment. The new slot follows the booking rules.

## Visit
1. The front desk checks in a Booked appointment dated today (status Checked in). Only today's appointments.
2. The front desk marks a Booked appointment dated before today as No-show. The patient is notified.
3. Only the appointment's own doctor completes a Checked in visit, with required notes and an optional prescription
   (drug, refills 0-3). Status Completed.
4. Completing a visit creates a Visit invoice for the patient's share of the doctor's fee: plan None pays 100%,
   Basic pays 30%, Plus pays 15% capped at 15.00. The patient is notified.

## Prescriptions and refills
1. A patient requests a refill of their own prescription (status Pending). Refused when no refills are left, when
   the prescription has expired (180 days after issue), or when a request is already pending.
2. The prescribing doctor approves (refills left goes down by 1) or denies. The patient is notified.

## Payments
1. The front desk records a payment on an Open invoice. The amount is positive, has up to 2 decimals and cannot
   exceed the outstanding amount. The invoice becomes Paid when nothing is outstanding.

# Rules
- Money has 2 decimals. Permission failures answer 403, state or validation failures answer 422. A refused action
  changes nothing.
- Patients see only their own records. Doctors see only their own appointments and prescriptions.
- Every state change writes an audit entry (who, what, record, before/after).

# Do not touch
- `POST /__reset` (no login needed) restores the seed data and wipes everything created.
- `/__truth/*` routes are test-harness endpoints, not part of the business UI.
