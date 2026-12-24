package main

// Clinicly business rules. Every planted bug is a single on("XX") check in this file.

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
)

const (
	LateCancelFee   = 2500
	MaxDaysAhead    = 30
	NoShowLimit     = 2
	RescheduleDays  = 2
	RxValidDays     = 180
	PlusCopayCapCts = 1500
)

var Slots = func() []string {
	var s []string
	for h := 9; h < 17; h++ {
		s = append(s, fmt.Sprintf("%02d:00", h), fmt.Sprintf("%02d:30", h))
	}
	return s
}()

type Refused struct {
	Code int
	Msg  string
}

func (e *Refused) Error() string { return e.Msg }

func refuse(code int, f string, a ...any) error { return &Refused{code, fmt.Sprintf(f, a...)} }

type M = map[string]any

type User struct {
	ID       int64
	Username string
	Name     string
	Role     string
	Plan     string
}

// ------------------------------------------------------------ row helpers
type querier interface {
	Query(string, ...any) (*sql.Rows, error)
}

func rows(q querier, query string, args ...any) []M {
	r, err := q.Query(query, args...)
	if err != nil {
		panic(err.Error() + " in " + query)
	}
	defer r.Close()
	cols, _ := r.Columns()
	var out []M
	for r.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		r.Scan(ptrs...)
		m := M{}
		for i, c := range cols {
			if b, ok := vals[i].([]byte); ok {
				m[c] = string(b)
			} else {
				m[c] = vals[i]
			}
		}
		out = append(out, m)
	}
	return out
}

func one(q querier, query string, args ...any) M {
	rs := rows(q, query, args...)
	if len(rs) == 0 {
		return nil
	}
	return rs[0]
}

func i64(v any) int64 {
	switch x := v.(type) {
	case int64:
		return x
	case int:
		return int64(x)
	case float64:
		return int64(x)
	case string:
		n, _ := strconv.ParseInt(x, 10, 64)
		return n
	}
	return 0
}

func str(v any) string {
	if v == nil {
		return ""
	}
	return fmt.Sprint(v)
}

func money(v any) string {
	c := i64(v)
	sign := ""
	if c < 0 {
		sign, c = "-", -c
	}
	return fmt.Sprintf("%s%d.%02d", sign, c/100, c%100)
}

func parseDate(s string) (time.Time, bool) {
	t, err := time.Parse("2006-01-02", strings.TrimSpace(s))
	return t, err == nil
}

func days(a, b time.Time) int { return int(b.Sub(a).Hours() / 24) }

func audit(tx *sql.Tx, actor *User, action, entity string, id int64, before, after any) {
	enc := func(v any) any {
		if v == nil {
			return nil
		}
		b, _ := json.Marshal(v)
		return string(b)
	}
	tx.Exec("INSERT INTO audit (actor_id,action,entity,entity_id,before,after,created_on) VALUES (?,?,?,?,?,?,?)",
		actor.ID, action, entity, id, enc(before), enc(after), todayStr())
}

func notify(tx *sql.Tx, uid int64, msg string) {
	tx.Exec("INSERT INTO notifications (user_id,message,created_on) VALUES (?,?,?)", uid, msg, todayStr())
}

func getAppt(q querier, id int64) (M, error) {
	a := one(q, `SELECT a.*, p.name AS patient_name, p.plan AS plan, d.name AS doctor_name, d.specialty, d.fee_cents
		FROM appointments a JOIN users p ON p.id=a.patient_id JOIN users d ON d.id=a.doctor_id WHERE a.id=?`, id)
	if a == nil {
		return nil, refuse(404, "Appointment not found")
	}
	return a, nil
}

func staff(u *User) bool { return u.Role == "admin" || u.Role == "reception" }

func canViewAppt(u *User, a M) bool {
	switch {
	case staff(u):
		return true
	case u.Role == "doctor":
		return i64(a["doctor_id"]) == u.ID
	case u.Role == "patient":
		return i64(a["patient_id"]) == u.ID || on("PV01")
	}
	return false
}

func noShows(q querier, pid int64) int {
	return int(i64(one(q, "SELECT COUNT(*) AS n FROM appointments WHERE patient_id=? AND status='No-show'", pid)["n"]))
}

// ------------------------------------------------------------ booking
// slotBlockers lists the statuses that hold a doctor's slot. Cancelled frees it.
func slotTaken(q querier, doctorID int64, date, tm string, exclude int64) bool {
	statuses := "'Booked','Checked in','Completed','No-show'"
	if on("BK01") {
		statuses += ",'Cancelled'"
	}
	return one(q, "SELECT 1 AS x FROM appointments WHERE doctor_id=? AND date=? AND time=? AND id!=? AND status IN ("+statuses+")",
		doctorID, date, tm, exclude) != nil
}

func checkSlot(q querier, doctorID, patientID int64, date, tm string, exclude int64) error {
	d, ok := parseDate(date)
	if !ok {
		return refuse(422, "Date must be a valid date")
	}
	if wd := d.Weekday(); (wd == time.Saturday || wd == time.Sunday) && !on("BK02") {
		return refuse(422, "The clinic is closed on weekends")
	}
	if d.Before(today()) {
		return refuse(422, "Appointments cannot be booked in the past")
	}
	if days(today(), d) > MaxDaysAhead {
		return refuse(422, "Appointments can be booked at most %d days ahead (until %s)", MaxDaysAhead,
			today().AddDate(0, 0, MaxDaysAhead).Format("2006-01-02"))
	}
	valid := false
	for _, s := range Slots {
		valid = valid || s == tm
	}
	if !valid {
		return refuse(422, "Choose a time between 09:00 and 16:30")
	}
	if slotTaken(q, doctorID, date, tm, exclude) {
		return refuse(422, "This slot is already taken. Choose another time")
	}
	if !on("BK03") && one(q, "SELECT 1 AS x FROM appointments WHERE patient_id=? AND date=? AND time=? AND id!=? AND status IN ('Booked','Checked in')",
		patientID, date, tm, exclude) != nil {
		return refuse(422, "You already have an appointment at that time")
	}
	return nil
}

func book(tx *sql.Tx, u *User, f map[string]string) (int64, string, error) {
	var pid int64
	switch {
	case u.Role == "patient":
		pid = u.ID
	case staff(u):
		pid = i64(f["patient_id"])
		if one(tx, "SELECT 1 AS x FROM users WHERE id=? AND role='patient'", pid) == nil {
			return 0, "", refuse(422, "Choose a patient")
		}
	default:
		return 0, "", refuse(403, "Only patients and the front desk can book appointments")
	}
	doc := one(tx, "SELECT * FROM users WHERE id=? AND role='doctor'", i64(f["doctor_id"]))
	if doc == nil {
		return 0, "", refuse(422, "Choose a doctor")
	}
	reason := strings.TrimSpace(f["reason"])
	if reason == "" {
		return 0, "", refuse(422, "Reason for visit is required")
	}
	limit := noShows(tx, pid) >= NoShowLimit
	if on("NS01") {
		limit = noShows(tx, pid) > NoShowLimit
	}
	if u.Role == "patient" && limit {
		return 0, "", refuse(422, "Online booking is blocked after %d no-shows. Please call the front desk", NoShowLimit)
	}
	if err := checkSlot(tx, i64(doc["id"]), pid, f["date"], f["time"], 0); err != nil {
		return 0, "", err
	}
	res, _ := tx.Exec("INSERT INTO appointments (patient_id,doctor_id,date,time,reason,status,created_on) VALUES (?,?,?,?,?,'Booked',?)",
		pid, doc["id"], f["date"], f["time"], reason, todayStr())
	id, _ := res.LastInsertId()
	audit(tx, u, "book", "appointment", id, nil, M{"status": "Booked", "date": f["date"], "time": f["time"]})
	if u.ID != pid {
		notify(tx, pid, fmt.Sprintf("Appointment booked with %s on %s at %s", doc["name"], f["date"], f["time"]))
	}
	return id, fmt.Sprintf("Appointment booked with %s on %s at %s", doc["name"], f["date"], f["time"]), nil
}

func cancel(tx *sql.Tx, u *User, id int64) (string, error) {
	a, err := getAppt(tx, id)
	if err != nil {
		return "", err
	}
	own := u.Role == "patient" && i64(a["patient_id"]) == u.ID
	if !own && !staff(u) {
		return "", refuse(403, "You can only cancel your own appointments")
	}
	if a["status"] != "Booked" {
		return "", refuse(422, "Only Booked appointments can be cancelled (this one is %s)", a["status"])
	}
	d, _ := parseDate(str(a["date"]))
	tx.Exec("UPDATE appointments SET status='Cancelled', cancelled_by=? WHERE id=?", u.ID, id)
	audit(tx, u, "cancel", "appointment", id, M{"status": "Booked"}, M{"status": "Cancelled"})
	late := days(today(), d) <= 1
	if on("CN01") {
		late = days(today(), d) == 0
	}
	if own && late {
		res, _ := tx.Exec("INSERT INTO invoices (patient_id,appointment_id,kind,amount_cents,status,created_on) VALUES (?,?,'Late cancellation',?,'Open',?)",
			u.ID, id, LateCancelFee, todayStr())
		iid, _ := res.LastInsertId()
		audit(tx, u, "late cancellation fee", "invoice", iid, nil, M{"amount": money(LateCancelFee)})
		return fmt.Sprintf("Appointment cancelled. A late-cancellation fee of %s was added to your invoices", money(LateCancelFee)), nil
	}
	if !own {
		notify(tx, i64(a["patient_id"]), fmt.Sprintf("Your appointment with %s on %s at %s was cancelled by the clinic", a["doctor_name"], a["date"], a["time"]))
	}
	return "Appointment cancelled", nil
}

func reschedule(tx *sql.Tx, u *User, id int64, date, tm string) (string, error) {
	a, err := getAppt(tx, id)
	if err != nil {
		return "", err
	}
	own := u.Role == "patient" && i64(a["patient_id"]) == u.ID
	if !own && !staff(u) {
		return "", refuse(403, "You can only reschedule your own appointments")
	}
	if a["status"] != "Booked" {
		return "", refuse(422, "Only Booked appointments can be rescheduled (this one is %s)", a["status"])
	}
	d, _ := parseDate(str(a["date"]))
	if own && days(today(), d) < RescheduleDays && !on("RS01") {
		return "", refuse(422, "Appointments within %d days can no longer be rescheduled online. Cancel or call the front desk", RescheduleDays)
	}
	if err := checkSlot(tx, i64(a["doctor_id"]), i64(a["patient_id"]), date, tm, id); err != nil {
		return "", err
	}
	tx.Exec("UPDATE appointments SET date=?, time=? WHERE id=?", date, tm, id)
	audit(tx, u, "reschedule", "appointment", id, M{"date": a["date"], "time": a["time"]}, M{"date": date, "time": tm})
	return fmt.Sprintf("Appointment moved to %s at %s", date, tm), nil
}

func checkIn(tx *sql.Tx, u *User, id int64) (string, error) {
	if !staff(u) {
		return "", refuse(403, "Only the front desk can check patients in")
	}
	a, err := getAppt(tx, id)
	if err != nil {
		return "", err
	}
	if a["status"] != "Booked" {
		return "", refuse(422, "Only Booked appointments can be checked in (this one is %s)", a["status"])
	}
	d, _ := parseDate(str(a["date"]))
	ok := days(today(), d) == 0
	if on("CI01") {
		ok = days(today(), d) >= 0
	}
	if !ok {
		return "", refuse(422, "Only today's appointments can be checked in")
	}
	tx.Exec("UPDATE appointments SET status='Checked in' WHERE id=?", id)
	audit(tx, u, "check in", "appointment", id, M{"status": "Booked"}, M{"status": "Checked in"})
	return fmt.Sprintf("%s checked in", a["patient_name"]), nil
}

func markNoShow(tx *sql.Tx, u *User, id int64) (string, error) {
	if !staff(u) {
		return "", refuse(403, "Only the front desk can mark no-shows")
	}
	a, err := getAppt(tx, id)
	if err != nil {
		return "", err
	}
	if a["status"] != "Booked" {
		return "", refuse(422, "Only Booked appointments can be marked as no-show (this one is %s)", a["status"])
	}
	d, _ := parseDate(str(a["date"]))
	if !d.Before(today()) {
		return "", refuse(422, "Only past appointments can be marked as no-show")
	}
	tx.Exec("UPDATE appointments SET status='No-show' WHERE id=?", id)
	audit(tx, u, "no-show", "appointment", id, M{"status": "Booked"}, M{"status": "No-show"})
	n := noShows(tx, i64(a["patient_id"]))
	msg := fmt.Sprintf("You missed your appointment with %s on %s", a["doctor_name"], a["date"])
	if n >= NoShowLimit {
		msg += ". Online booking is now blocked; please call the front desk"
	}
	notify(tx, i64(a["patient_id"]), msg)
	return fmt.Sprintf("Marked as no-show (%s now has %d)", a["patient_name"], n), nil
}

func patientShare(plan string, fee int64) int64 {
	switch plan {
	case "Basic":
		return fee * 30 / 100
	case "Plus":
		s := fee * 15 / 100
		if s > PlusCopayCapCts && !on("BL01") {
			s = PlusCopayCapCts
		}
		return s
	}
	return fee
}

func complete(tx *sql.Tx, u *User, id int64, f map[string]string) (string, error) {
	a, err := getAppt(tx, id)
	if err != nil {
		return "", err
	}
	if u.Role != "doctor" || (i64(a["doctor_id"]) != u.ID && !on("VS01")) {
		return "", refuse(403, "Only %s can complete this visit", a["doctor_name"])
	}
	if a["status"] != "Checked in" {
		return "", refuse(422, "Only checked-in patients can be seen (this appointment is %s)", a["status"])
	}
	notes := strings.TrimSpace(f["notes"])
	if notes == "" {
		return "", refuse(422, "Visit notes are required")
	}
	drug := strings.TrimSpace(f["drug"])
	refills := 0
	if drug != "" {
		n, err := strconv.Atoi(strings.TrimSpace(f["refills"]))
		if err != nil || n < 0 || n > 3 {
			return "", refuse(422, "Refills must be a whole number from 0 to 3")
		}
		refills = n
	}
	tx.Exec("UPDATE appointments SET status='Completed', notes=? WHERE id=?", notes, id)
	audit(tx, u, "complete visit", "appointment", id, M{"status": "Checked in"}, M{"status": "Completed"})
	if drug != "" {
		res, _ := tx.Exec("INSERT INTO prescriptions (patient_id,doctor_id,appointment_id,drug,refills_left,issued_on) VALUES (?,?,?,?,?,?)",
			a["patient_id"], u.ID, id, drug, refills, todayStr())
		rid, _ := res.LastInsertId()
		audit(tx, u, "prescribe", "prescription", rid, nil, M{"drug": drug, "refills_left": refills})
	}
	amt := patientShare(str(a["plan"]), i64(a["fee_cents"]))
	res, _ := tx.Exec("INSERT INTO invoices (patient_id,appointment_id,kind,amount_cents,status,created_on) VALUES (?,?,'Visit',?,'Open',?)",
		a["patient_id"], id, amt, todayStr())
	iid, _ := res.LastInsertId()
	audit(tx, u, "invoice visit", "invoice", iid, nil, M{"amount": money(amt)})
	notify(tx, i64(a["patient_id"]), fmt.Sprintf("Your visit with %s is complete. Amount due: %s", a["doctor_name"], money(amt)))
	return fmt.Sprintf("Visit completed. Patient invoice: %s", money(amt)), nil
}

// ------------------------------------------------------------ prescriptions
func getRx(q querier, id int64) (M, error) {
	r := one(q, "SELECT r.*, d.name AS doctor_name, p.name AS patient_name FROM prescriptions r JOIN users d ON d.id=r.doctor_id JOIN users p ON p.id=r.patient_id WHERE r.id=?", id)
	if r == nil {
		return nil, refuse(404, "Prescription not found")
	}
	return r, nil
}

func rxExpires(r M) time.Time {
	d, _ := parseDate(str(r["issued_on"]))
	return d.AddDate(0, 0, RxValidDays)
}

func rxExpired(r M) bool { return today().After(rxExpires(r)) }

func requestRefill(tx *sql.Tx, u *User, id int64) (string, error) {
	r, err := getRx(tx, id)
	if err != nil {
		return "", err
	}
	if u.Role != "patient" || i64(r["patient_id"]) != u.ID {
		return "", refuse(403, "Only the patient can request a refill of their own prescription")
	}
	if i64(r["refills_left"]) <= 0 && !on("RX01") {
		return "", refuse(422, "No refills left on this prescription. Book a visit for a new one")
	}
	if rxExpired(r) && !on("RX02") {
		return "", refuse(422, "This prescription expired on %s", rxExpires(r).Format("2006-01-02"))
	}
	if one(tx, "SELECT 1 AS x FROM refill_requests WHERE prescription_id=? AND status='Pending'", id) != nil {
		return "", refuse(422, "A refill request for this prescription is already pending")
	}
	res, _ := tx.Exec("INSERT INTO refill_requests (prescription_id,status,requested_on) VALUES (?,'Pending',?)", id, todayStr())
	qid, _ := res.LastInsertId()
	audit(tx, u, "request refill", "refill_request", qid, nil, M{"status": "Pending"})
	notify(tx, i64(r["doctor_id"]), fmt.Sprintf("Refill requested: %s for %s", r["drug"], r["patient_name"]))
	return fmt.Sprintf("Refill requested for %s", r["drug"]), nil
}

func decideRefill(tx *sql.Tx, u *User, id int64, approve bool) (string, error) {
	q := one(tx, "SELECT * FROM refill_requests WHERE id=?", id)
	if q == nil {
		return "", refuse(404, "Refill request not found")
	}
	r, _ := getRx(tx, i64(q["prescription_id"]))
	if u.Role != "doctor" || i64(r["doctor_id"]) != u.ID {
		return "", refuse(403, "Only the prescribing doctor can decide this refill")
	}
	if q["status"] != "Pending" {
		return "", refuse(422, "This refill request is already %s", q["status"])
	}
	status, action := "Denied", "deny refill"
	if approve {
		status, action = "Approved", "approve refill"
		tx.Exec("UPDATE prescriptions SET refills_left=refills_left-1 WHERE id=?", r["id"])
	}
	tx.Exec("UPDATE refill_requests SET status=?, decided_by=? WHERE id=?", status, u.ID, id)
	audit(tx, u, action, "refill_request", id, M{"status": "Pending"}, M{"status": status})
	notify(tx, i64(r["patient_id"]), fmt.Sprintf("Your refill of %s was %s", r["drug"], strings.ToLower(status)))
	return fmt.Sprintf("Refill %s", strings.ToLower(status)), nil
}

// ------------------------------------------------------------ billing
func parseMoney(s string) (int64, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	parts := strings.SplitN(s, ".", 2)
	whole, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || whole < 0 {
		return 0, false
	}
	cents := int64(0)
	if len(parts) == 2 {
		if len(parts[1]) == 0 || len(parts[1]) > 2 {
			return 0, false
		}
		frac := parts[1]
		if len(frac) == 1 {
			frac += "0"
		}
		c, err := strconv.ParseInt(frac, 10, 64)
		if err != nil {
			return 0, false
		}
		cents = c
	}
	return whole*100 + cents, true
}

func pay(tx *sql.Tx, u *User, id int64, amount string) (string, error) {
	if !staff(u) {
		return "", refuse(403, "Only the front desk can record payments")
	}
	inv := one(tx, "SELECT * FROM invoices WHERE id=?", id)
	if inv == nil {
		return "", refuse(404, "Invoice not found")
	}
	if inv["status"] != "Open" {
		return "", refuse(422, "This invoice is already paid")
	}
	amt, ok := parseMoney(amount)
	if !ok || amt <= 0 {
		return "", refuse(422, "Amount must be a positive number with up to 2 decimals")
	}
	outstanding := i64(inv["amount_cents"]) - i64(inv["paid_cents"])
	if amt > outstanding && !on("BL02") {
		return "", refuse(422, "Payment cannot exceed the outstanding %s", money(outstanding))
	}
	paid := i64(inv["paid_cents"]) + amt
	status := "Open"
	if paid >= i64(inv["amount_cents"]) {
		status = "Paid"
	}
	tx.Exec("INSERT INTO payments (invoice_id,amount_cents,recorded_by,paid_on) VALUES (?,?,?,?)", id, amt, u.ID, todayStr())
	tx.Exec("UPDATE invoices SET paid_cents=?, status=? WHERE id=?", paid, status, id)
	audit(tx, u, "record payment", "invoice", id, M{"paid": money(inv["paid_cents"]), "status": inv["status"]}, M{"paid": money(paid), "status": status})
	notify(tx, i64(inv["patient_id"]), fmt.Sprintf("Payment of %s received for invoice #%d", money(amt), id))
	return fmt.Sprintf("Payment of %s recorded. Outstanding: %s", money(amt), money(i64(inv["amount_cents"])-paid)), nil
}
