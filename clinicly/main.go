// Clinicly: a clinic appointments app used as a QA test bed. Bugs are switched in bugs.go only.
package main

import (
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io/fs"
	"log"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
)

//go:embed templates/*.html
var tplFS embed.FS

//go:embed static
var staticFS embed.FS

var (
	pages      = map[string]*template.Template{}
	truthToken = envOr("CLINICLY_TRUTH_TOKEN", "clinicly-truth")
	sessMu     sync.Mutex
	sessions   = map[string]*session{}
)

type session struct {
	UserID int64
	Flash  []string
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

func loadTemplates() {
	funcs := template.FuncMap{
		"money": money, "i64": i64, "str": str,
		"eq2": func(a, b any) bool { return str(a) == str(b) },
		"slots": func() []string { return Slots },
	}
	names, _ := fs.Glob(tplFS, "templates/*.html")
	for _, n := range names {
		base := strings.TrimSuffix(strings.TrimPrefix(n, "templates/"), ".html")
		if base == "base" {
			continue
		}
		pages[base] = template.Must(template.New("base.html").Funcs(funcs).ParseFS(tplFS, "templates/base.html", n))
	}
}

// ------------------------------------------------------------ request context
type ctx struct {
	w    http.ResponseWriter
	r    *http.Request
	user *User
	sid  string
}

func (c *ctx) id() int64 {
	n, _ := strconv.ParseInt(c.r.PathValue("id"), 10, 64)
	return n
}

func (c *ctx) form() map[string]string {
	c.r.ParseForm()
	m := map[string]string{}
	for k, v := range c.r.PostForm {
		if len(v) > 0 {
			m[k] = v[0]
		}
	}
	return m
}

func (c *ctx) flash(msg string) {
	sessMu.Lock()
	defer sessMu.Unlock()
	if s := sessions[c.sid]; s != nil {
		s.Flash = append(s.Flash, msg)
	}
}

func (c *ctx) takeFlash() []string {
	sessMu.Lock()
	defer sessMu.Unlock()
	s := sessions[c.sid]
	if s == nil {
		return nil
	}
	f := s.Flash
	s.Flash = nil
	return f
}

func (c *ctx) render(code int, page string, data M) {
	if data == nil {
		data = M{}
	}
	data["me"] = c.user
	data["today"] = todayStr()
	data["path"] = c.r.URL.Path
	if c.user != nil {
		data["flash"] = c.takeFlash()
		data["notif_count"] = one(DB, "SELECT COUNT(*) AS n FROM notifications WHERE user_id=?", c.user.ID)["n"]
	}
	c.w.Header().Set("Content-Type", "text/html; charset=utf-8")
	c.w.WriteHeader(code)
	if err := pages[page].ExecuteTemplate(c.w, "base.html", data); err != nil {
		log.Printf("template %s: %v", page, err)
	}
}

func (c *ctx) fail(err error) {
	var rf *Refused
	if !errors.As(err, &rf) {
		panic(err)
	}
	titles := map[int]string{403: "Not allowed", 404: "Not found", 422: "Action refused"}
	c.render(rf.Code, "error", M{"title": titles[rf.Code], "message": rf.Msg})
}

func (c *ctx) redirect(to string) { http.Redirect(c.w, c.r, to, http.StatusSeeOther) }

func (c *ctx) back(def string) {
	if n := c.r.PostFormValue("next"); strings.HasPrefix(n, "/") && !strings.HasPrefix(n, "//") {
		def = n
	}
	c.redirect(def)
}

// act runs one state-changing rule in a transaction; refused actions roll back and change nothing.
func (c *ctx) act(fn func(tx *sql.Tx) (string, error)) bool {
	dbMu.Lock()
	defer dbMu.Unlock()
	tx, err := DB.Begin()
	if err != nil {
		panic(err)
	}
	msg, err := fn(tx)
	if err != nil {
		tx.Rollback()
		c.fail(err)
		return false
	}
	if err := tx.Commit(); err != nil {
		panic(err)
	}
	if msg != "" {
		c.flash(msg)
	}
	return true
}

type handler func(c *ctx)

func newSID() string {
	b := make([]byte, 16)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func wrap(auth bool, h handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c := &ctx{w: w, r: r}
		defer func() {
			if e := recover(); e != nil {
				log.Printf("panic %s %s: %v", r.Method, r.URL.Path, e)
				http.Error(w, "Internal error", 500)
			}
		}()
		if ck, err := r.Cookie("clinicly_session"); err == nil {
			sessMu.Lock()
			s := sessions[ck.Value]
			sessMu.Unlock()
			if s != nil {
				c.sid = ck.Value
				if u := one(DB, "SELECT id, username, name, role, plan FROM users WHERE id=?", s.UserID); u != nil {
					c.user = &User{ID: i64(u["id"]), Username: str(u["username"]), Name: str(u["name"]), Role: str(u["role"]), Plan: str(u["plan"])}
				}
			}
		}
		if auth && c.user == nil {
			if r.Method == http.MethodGet {
				c.redirect("/login?next=" + url.QueryEscape(r.URL.RequestURI()))
			} else {
				c.redirect("/login")
			}
			return
		}
		h(c)
	}
}

func notFound(c *ctx) {
	if c.user == nil {
		http.Error(c.w, "Not found", 404)
		return
	}
	c.render(404, "error", M{"title": "Not found", "message": "There is no page at this address"})
}

// ------------------------------------------------------------ auth
func loginPage(c *ctx) {
	if c.r.Method == http.MethodGet {
		c.render(200, "login", M{"next": c.r.URL.Query().Get("next")})
		return
	}
	f := c.form()
	u := one(DB, "SELECT * FROM users WHERE username=?", strings.ToLower(strings.TrimSpace(f["username"])))
	if u == nil || !checkPassword(str(u["password"]), f["password"]) {
		c.render(401, "login", M{"error": "Wrong username or password", "next": c.r.URL.Query().Get("next")})
		return
	}
	sid := newSID()
	sessMu.Lock()
	sessions[sid] = &session{UserID: i64(u["id"])}
	sessMu.Unlock()
	http.SetCookie(c.w, &http.Cookie{Name: "clinicly_session", Value: sid, Path: "/", HttpOnly: true, SameSite: http.SameSiteLaxMode})
	next := c.r.URL.Query().Get("next")
	if !strings.HasPrefix(next, "/") || strings.HasPrefix(next, "//") {
		next = "/"
	}
	c.redirect(next)
}

func logout(c *ctx) {
	sessMu.Lock()
	delete(sessions, c.sid)
	sessMu.Unlock()
	http.SetCookie(c.w, &http.Cookie{Name: "clinicly_session", Value: "", Path: "/", MaxAge: -1})
	c.redirect("/login")
}

// ------------------------------------------------------------ pages
const apptCols = `a.*, p.name AS patient_name, d.name AS doctor_name, d.specialty FROM appointments a
	JOIN users p ON p.id=a.patient_id JOIN users d ON d.id=a.doctor_id`

func dashboard(c *ctx) {
	u := c.user
	data := M{}
	t := todayStr()
	switch u.Role {
	case "patient":
		data["upcoming"] = rows(DB, "SELECT "+apptCols+" WHERE a.patient_id=? AND a.date>=? AND a.status IN ('Booked','Checked in') ORDER BY a.date, a.time", u.ID, t)
		data["open_invoices"] = rows(DB, "SELECT * FROM invoices WHERE patient_id=? AND status='Open' ORDER BY id", u.ID)
		data["no_shows"] = noShows(DB, u.ID)
		data["blocked"] = noShows(DB, u.ID) >= NoShowLimit
	case "doctor":
		data["waiting"] = rows(DB, "SELECT "+apptCols+" WHERE a.doctor_id=? AND a.status='Checked in' ORDER BY a.date, a.time", u.ID)
		data["todays"] = rows(DB, "SELECT "+apptCols+" WHERE a.doctor_id=? AND a.date=? ORDER BY a.time", u.ID, t)
		data["refills"] = rows(DB, `SELECT q.*, r.drug, p.name AS patient_name FROM refill_requests q JOIN prescriptions r ON r.id=q.prescription_id
			JOIN users p ON p.id=r.patient_id WHERE r.doctor_id=? AND q.status='Pending' ORDER BY q.id`, u.ID)
	default:
		data["todays"] = rows(DB, "SELECT "+apptCols+" WHERE a.date=? ORDER BY a.time, d.name", t)
		data["overdue"] = rows(DB, "SELECT "+apptCols+" WHERE a.date<? AND a.status='Booked' ORDER BY a.date, a.time", t)
		data["open_total"] = money(one(DB, "SELECT COALESCE(SUM(amount_cents-paid_cents),0) AS n FROM invoices WHERE status='Open'")["n"])
	}
	c.render(200, "dashboard", data)
}

func apptList(c *ctx) {
	u := c.user
	q := "SELECT " + apptCols
	var rs []M
	switch u.Role {
	case "patient":
		rs = rows(DB, q+" WHERE a.patient_id=? ORDER BY a.date DESC, a.time DESC", u.ID)
	case "doctor":
		rs = rows(DB, q+" WHERE a.doctor_id=? ORDER BY a.date DESC, a.time DESC", u.ID)
	default:
		rs = rows(DB, q+" ORDER BY a.date DESC, a.time DESC")
	}
	c.render(200, "appointments", M{"rows": rs})
}

func formLists() M {
	return M{
		"doctors":  rows(DB, "SELECT * FROM users WHERE role='doctor' ORDER BY name"),
		"patients": rows(DB, "SELECT * FROM users WHERE role='patient' ORDER BY name"),
	}
}

func apptNew(c *ctx) {
	if c.user.Role != "patient" && !staff(c.user) {
		c.fail(refuse(403, "Only patients and the front desk can book appointments"))
		return
	}
	if c.r.Method == http.MethodPost {
		var id int64
		if c.act(func(tx *sql.Tx) (string, error) {
			n, msg, err := book(tx, c.user, c.form())
			id = n
			return msg, err
		}) {
			c.redirect(fmt.Sprintf("/appointments/%d", id))
		}
		return
	}
	data := formLists()
	data["doctor_id"] = c.r.URL.Query().Get("doctor")
	data["date"] = c.r.URL.Query().Get("date")
	data["time"] = c.r.URL.Query().Get("time")
	data["blocked"] = c.user.Role == "patient" && noShows(DB, c.user.ID) >= NoShowLimit
	c.render(200, "appointment_new", data)
}

func apptView(c *ctx) {
	a, err := getAppt(DB, c.id())
	if err != nil {
		c.fail(err)
		return
	}
	if !canViewAppt(c.user, a) {
		c.fail(refuse(403, "You can only view your own appointments"))
		return
	}
	u := c.user
	d, _ := parseDate(str(a["date"]))
	own := u.Role == "patient" && i64(a["patient_id"]) == u.ID
	booked := a["status"] == "Booked"
	data := M{
		"a":              a,
		"can_cancel":     booked && (own || staff(u)),
		"late_fee":       own && booked && days(today(), d) <= 1,
		"can_reschedule": booked && (staff(u) || (own && days(today(), d) >= RescheduleDays)),
		"can_checkin":    booked && staff(u) && days(today(), d) == 0,
		"can_noshow":     booked && staff(u) && d.Before(today()),
		"can_complete":   a["status"] == "Checked in" && u.Role == "doctor" && i64(a["doctor_id"]) == u.ID,
		"show_notes":     u.Role != "reception",
		"rx":             rows(DB, "SELECT * FROM prescriptions WHERE appointment_id=? ORDER BY id", a["id"]),
	}
	if u.Role != "doctor" {
		data["invoices"] = rows(DB, "SELECT * FROM invoices WHERE appointment_id=? ORDER BY id", a["id"])
	}
	c.render(200, "appointment", data)
}

func apptAction(fn func(tx *sql.Tx, u *User, id int64, f map[string]string) (string, error)) handler {
	return func(c *ctx) {
		id := c.id()
		f := c.form()
		if c.act(func(tx *sql.Tx) (string, error) { return fn(tx, c.user, id, f) }) {
			c.back(fmt.Sprintf("/appointments/%d", id))
		}
	}
}

func schedule(c *ctx) {
	date := c.r.URL.Query().Get("date")
	if _, ok := parseDate(date); !ok {
		date = todayStr()
	}
	docs := rows(DB, "SELECT * FROM users WHERE role='doctor' ORDER BY name")
	type cell struct {
		Time  string
		Taken bool
	}
	var grid []M
	for _, d := range docs {
		var cells []cell
		for _, s := range Slots {
			cells = append(cells, cell{s, slotTaken(DB, i64(d["id"]), date, s, 0)})
		}
		grid = append(grid, M{"doctor": d, "cells": cells})
	}
	dt, _ := parseDate(date)
	c.render(200, "schedule", M{"date": date, "weekday": dt.Weekday().String(), "grid": grid,
		"can_book": c.user.Role == "patient" || staff(c.user)})
}

func rxList(c *ctx) {
	u := c.user
	q := `SELECT r.*, d.name AS doctor_name, p.name AS patient_name,
		(SELECT status FROM refill_requests q WHERE q.prescription_id=r.id ORDER BY q.id DESC LIMIT 1) AS last_request
		FROM prescriptions r JOIN users d ON d.id=r.doctor_id JOIN users p ON p.id=r.patient_id`
	var rs []M
	switch u.Role {
	case "patient":
		rs = rows(DB, q+" WHERE r.patient_id=? ORDER BY r.id", u.ID)
	case "doctor":
		rs = rows(DB, q+" WHERE r.doctor_id=? ORDER BY r.id", u.ID)
	case "admin":
		rs = rows(DB, q+" ORDER BY r.id")
	default:
		c.fail(refuse(403, "The front desk cannot view prescriptions"))
		return
	}
	for _, r := range rs {
		r["expires"] = rxExpires(r).Format("2006-01-02")
		r["expired"] = rxExpired(r)
		r["can_request"] = u.Role == "patient" && i64(r["refills_left"]) > 0 && !rxExpired(r) && r["last_request"] != "Pending"
	}
	data := M{"rows": rs}
	if u.Role == "doctor" || u.Role == "admin" {
		rq := `SELECT q.*, r.drug, r.refills_left, r.doctor_id, p.name AS patient_name FROM refill_requests q JOIN prescriptions r ON r.id=q.prescription_id
			JOIN users p ON p.id=r.patient_id`
		if u.Role == "doctor" {
			data["requests"] = rows(DB, rq+" WHERE r.doctor_id=? ORDER BY q.id DESC", u.ID)
		} else {
			data["requests"] = rows(DB, rq+" ORDER BY q.id DESC")
		}
	}
	c.render(200, "prescriptions", data)
}

func invoiceQuery(u *User) (string, []any, error) {
	q := `SELECT i.*, p.name AS patient_name, i.amount_cents-i.paid_cents AS outstanding FROM invoices i JOIN users p ON p.id=i.patient_id`
	switch {
	case u.Role == "patient":
		return q + " WHERE i.patient_id=?", []any{u.ID}, nil
	case staff(u):
		return q, nil, nil
	}
	return "", nil, refuse(403, "Doctors do not handle billing")
}

func invoiceList(c *ctx) {
	q, args, err := invoiceQuery(c.user)
	if err != nil {
		c.fail(err)
		return
	}
	c.render(200, "invoices", M{"rows": rows(DB, q+" ORDER BY i.id DESC", args...)})
}

func invoiceView(c *ctx) {
	q, args, err := invoiceQuery(c.user)
	if err != nil {
		c.fail(err)
		return
	}
	where := " WHERE i.id=?"
	if len(args) > 0 {
		where = " AND i.id=?"
	}
	inv := one(DB, q+where, append(args, c.id())...)
	if inv == nil {
		if one(DB, "SELECT 1 AS x FROM invoices WHERE id=?", c.id()) != nil {
			c.fail(refuse(403, "You can only view your own invoices"))
		} else {
			c.fail(refuse(404, "Invoice not found"))
		}
		return
	}
	c.render(200, "invoice", M{"inv": inv, "can_pay": staff(c.user) && inv["status"] == "Open",
		"payments": rows(DB, "SELECT y.*, u.name FROM payments y JOIN users u ON u.id=y.recorded_by WHERE invoice_id=? ORDER BY y.id", inv["id"])})
}

func invoicePay(c *ctx) {
	id := c.id()
	amount := c.form()["amount"]
	if c.act(func(tx *sql.Tx) (string, error) { return pay(tx, c.user, id, amount) }) {
		c.back(fmt.Sprintf("/invoices/%d", id))
	}
}

func notifications(c *ctx) {
	c.render(200, "notifications", M{"rows": rows(DB, "SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC", c.user.ID)})
}

func auditLog(c *ctx) {
	if c.user.Role != "admin" {
		c.fail(refuse(403, "Only an admin can read the audit log"))
		return
	}
	c.render(200, "audit", M{"rows": rows(DB, "SELECT a.*, u.name FROM audit a JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC")})
}

// ------------------------------------------------------------ test-bed endpoints (not linked)
func jsonOut(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func resetHandler(c *ctx) {
	resetDB()
	sessMu.Lock()
	sessions = map[string]*session{}
	sessMu.Unlock()
	jsonOut(c.w, M{"ok": true, "now": todayStr()})
}

func truthState(c *ctx) {
	if c.r.URL.Query().Get("token") != truthToken {
		http.NotFound(c.w, c.r)
		return
	}
	out := M{}
	for _, t := range rows(DB, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name") {
		rs := rows(DB, "SELECT * FROM "+str(t["name"])+" ORDER BY id")
		if rs == nil {
			rs = []M{}
		}
		for _, r := range rs {
			delete(r, "password")
		}
		out[str(t["name"])] = rs
	}
	jsonOut(c.w, out)
}

func truthBugs(c *ctx) {
	if c.r.URL.Query().Get("token") != truthToken {
		http.NotFound(c.w, c.r)
		return
	}
	jsonOut(c.w, M{"active": activeBugs()})
}

func routes() *http.ServeMux {
	mux := http.NewServeMux()
	st, _ := fs.Sub(staticFS, "static")
	mux.Handle("GET /static/", http.StripPrefix("/static/", http.FileServer(http.FS(st))))
	mux.HandleFunc("GET /login", wrap(false, loginPage))
	mux.HandleFunc("POST /login", wrap(false, loginPage))
	mux.HandleFunc("POST /logout", wrap(false, logout))
	mux.HandleFunc("GET /{$}", wrap(true, dashboard))
	mux.HandleFunc("GET /appointments", wrap(true, apptList))
	mux.HandleFunc("GET /appointments/new", wrap(true, apptNew))
	mux.HandleFunc("POST /appointments/new", wrap(true, apptNew))
	mux.HandleFunc("GET /appointments/{id}", wrap(true, apptView))
	mux.HandleFunc("POST /appointments/{id}/cancel", wrap(true, apptAction(func(tx *sql.Tx, u *User, id int64, f map[string]string) (string, error) { return cancel(tx, u, id) })))
	mux.HandleFunc("POST /appointments/{id}/reschedule", wrap(true, apptAction(func(tx *sql.Tx, u *User, id int64, f map[string]string) (string, error) {
		return reschedule(tx, u, id, f["date"], f["time"])
	})))
	mux.HandleFunc("POST /appointments/{id}/checkin", wrap(true, apptAction(func(tx *sql.Tx, u *User, id int64, f map[string]string) (string, error) { return checkIn(tx, u, id) })))
	mux.HandleFunc("POST /appointments/{id}/noshow", wrap(true, apptAction(func(tx *sql.Tx, u *User, id int64, f map[string]string) (string, error) { return markNoShow(tx, u, id) })))
	mux.HandleFunc("POST /appointments/{id}/complete", wrap(true, apptAction(complete)))
	mux.HandleFunc("GET /schedule", wrap(true, schedule))
	mux.HandleFunc("GET /prescriptions", wrap(true, rxList))
	mux.HandleFunc("POST /prescriptions/{id}/refill", wrap(true, func(c *ctx) {
		id := c.id()
		if c.act(func(tx *sql.Tx) (string, error) { return requestRefill(tx, c.user, id) }) {
			c.back("/prescriptions")
		}
	}))
	for _, v := range []string{"approve", "deny"} {
		approve := v == "approve"
		mux.HandleFunc("POST /refills/{id}/"+v, wrap(true, func(c *ctx) {
			id := c.id()
			if c.act(func(tx *sql.Tx) (string, error) { return decideRefill(tx, c.user, id, approve) }) {
				c.back("/prescriptions")
			}
		}))
	}
	mux.HandleFunc("GET /invoices", wrap(true, invoiceList))
	mux.HandleFunc("GET /invoices/{id}", wrap(true, invoiceView))
	mux.HandleFunc("POST /invoices/{id}/pay", wrap(true, invoicePay))
	mux.HandleFunc("GET /notifications", wrap(true, notifications))
	mux.HandleFunc("GET /audit", wrap(true, auditLog))
	mux.HandleFunc("POST /__reset", wrap(false, resetHandler))
	mux.HandleFunc("GET /__truth/state", wrap(false, truthState))
	mux.HandleFunc("GET /__truth/bugs", wrap(false, truthBugs))
	mux.HandleFunc("/", wrap(false, notFound))
	return mux
}

func main() {
	loadTemplates()
	if len(os.Args) > 1 && os.Args[1] == "reset" {
		resetDB()
		fmt.Println("Database reset:", dbPath())
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "selfcheck" {
		os.Exit(selfcheck())
	}
	if _, err := os.Stat(dbPath()); err != nil {
		resetDB()
	} else {
		openDB()
	}
	port := envOr("PORT", "4301")
	bugs := strings.Join(activeBugs(), ",")
	if bugs == "" {
		bugs = "none"
	}
	fmt.Printf("Clinicly on http://localhost:%s  bugs: %s  clock: %s  truth token: %s\n", port, bugs, todayStr(), truthToken)
	log.Fatal(http.ListenAndServe("127.0.0.1:"+port, routes()))
}
