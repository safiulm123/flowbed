package main

// Schema, seed and the fixed clock. `go run . reset` rebuilds the database.

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

const Password = "Clinicly!2026"

var (
	dbMu sync.Mutex
	DB   *sql.DB
)

func dbPath() string {
	if p := os.Getenv("CLINICLY_DB"); p != "" {
		return p
	}
	return filepath.Join("data", "clinicly.db")
}

func today() time.Time {
	s := os.Getenv("CLINICLY_NOW")
	if s == "" {
		s = "2026-05-04"
	}
	t, err := time.Parse("2006-01-02", s)
	if err != nil {
		t, _ = time.Parse("2006-01-02", "2026-05-04")
	}
	return t
}

func todayStr() string { return today().Format("2006-01-02") }

func openDB() {
	if DB != nil {
		DB.Close()
	}
	os.MkdirAll(filepath.Dir(dbPath()), 0o755)
	d, err := sql.Open("sqlite", dbPath()+"?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		panic(err)
	}
	d.SetMaxOpenConns(1)
	DB = d
}

func hashPassword(pw string) string {
	salt := make([]byte, 8)
	rand.Read(salt)
	k, _ := pbkdf2.Key(sha256.New, pw, salt, 10000, 32)
	return hex.EncodeToString(salt) + "$" + hex.EncodeToString(k)
}

func checkPassword(stored, pw string) bool {
	parts := strings.SplitN(stored, "$", 2)
	if len(parts) != 2 {
		return false
	}
	salt, err1 := hex.DecodeString(parts[0])
	want, err2 := hex.DecodeString(parts[1])
	if err1 != nil || err2 != nil {
		return false
	}
	k, _ := pbkdf2.Key(sha256.New, pw, salt, 10000, 32)
	return subtle.ConstantTimeCompare(k, want) == 1
}

const schema = `
DROP TABLE IF EXISTS audit;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS refill_requests;
DROP TABLE IF EXISTS prescriptions;
DROP TABLE IF EXISTS appointments;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','reception','doctor','patient')), password TEXT NOT NULL,
  specialty TEXT, fee_cents INTEGER, plan TEXT CHECK (plan IN ('None','Basic','Plus')));
CREATE TABLE appointments (
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES users(id), doctor_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL, time TEXT NOT NULL, reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Booked','Checked in','Completed','Cancelled','No-show')),
  notes TEXT, cancelled_by INTEGER REFERENCES users(id), created_on TEXT NOT NULL);
CREATE TABLE prescriptions (
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES users(id), doctor_id INTEGER NOT NULL REFERENCES users(id),
  appointment_id INTEGER REFERENCES appointments(id), drug TEXT NOT NULL, refills_left INTEGER NOT NULL, issued_on TEXT NOT NULL);
CREATE TABLE refill_requests (
  id INTEGER PRIMARY KEY, prescription_id INTEGER NOT NULL REFERENCES prescriptions(id),
  status TEXT NOT NULL CHECK (status IN ('Pending','Approved','Denied')), requested_on TEXT NOT NULL,
  decided_by INTEGER REFERENCES users(id));
CREATE TABLE invoices (
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES users(id), appointment_id INTEGER REFERENCES appointments(id),
  kind TEXT NOT NULL CHECK (kind IN ('Visit','Late cancellation')), amount_cents INTEGER NOT NULL,
  paid_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL CHECK (status IN ('Open','Paid')), created_on TEXT NOT NULL);
CREATE TABLE payments (
  id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id), amount_cents INTEGER NOT NULL,
  recorded_by INTEGER NOT NULL REFERENCES users(id), paid_on TEXT NOT NULL);
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL, created_on TEXT NOT NULL);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL, entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL, before TEXT, after TEXT, created_on TEXT NOT NULL);
`

type seedUser struct {
	username, name, role, specialty string
	fee                             int
	plan                            string
}

var seedUsers = []seedUser{
	{"ada", "Ada Admin", "admin", "", 0, ""},
	{"rita", "Rita Reyes", "reception", "", 0, ""},
	{"grey", "Dr. Gwen Grey", "doctor", "General practice", 8000, ""},
	{"hart", "Dr. Hugo Hart", "doctor", "Cardiology", 15000, ""},
	{"lin", "Dr. Lena Lin", "doctor", "Dermatology", 12000, ""},
	{"pat", "Pat Parker", "patient", "", 0, "Basic"},
	{"paula", "Paula Perez", "patient", "", 0, "Plus"},
	{"peter", "Peter Pike", "patient", "", 0, "None"},
	{"priya", "Priya Patel", "patient", "", 0, "Basic"},
	{"quinn", "Quinn Quade", "patient", "", 0, "Plus"},
	{"penny", "Penny Price", "patient", "", 0, "Basic"},
}

// patient, doctor, date, time, reason, status, notes, cancelled_by
var seedAppts = [][]any{
	{6, 3, "2026-05-04", "09:00", "Annual check-up", "Booked", nil, nil},
	{11, 3, "2026-05-04", "09:30", "Sore throat", "Booked", nil, nil},
	{7, 4, "2026-05-04", "10:00", "Chest pain follow-up", "Checked in", nil, nil},
	{9, 3, "2026-05-04", "11:00", "Blood test review", "Checked in", nil, nil},
	{6, 5, "2026-05-05", "14:00", "Skin rash", "Booked", nil, nil},
	{9, 3, "2026-05-06", "10:00", "Flu symptoms", "Cancelled", nil, 9},
	{10, 5, "2026-05-07", "09:30", "Mole check", "Booked", nil, nil},
	{11, 4, "2026-05-08", "11:30", "ECG", "Booked", nil, nil},
	{8, 3, "2026-04-20", "09:00", "Back pain", "No-show", nil, nil},
	{8, 4, "2026-04-27", "10:30", "Palpitations", "No-show", nil, nil},
	{10, 3, "2026-04-30", "15:00", "Vaccination", "Booked", nil, nil},
	{6, 3, "2026-04-15", "09:00", "Blood pressure", "Completed", "BP 142/90. Start Lisinopril; short Amoxicillin course for sinusitis.", nil},
	{10, 4, "2026-04-22", "13:00", "Cardio consult", "Completed", "Mild hyperlipidaemia. Statin started.", nil},
	{7, 3, "2026-04-10", "10:00", "Hay fever", "Completed", "Seasonal allergy. Antihistamine.", nil},
	{11, 5, "2026-05-12", "16:00", "Eczema", "Booked", nil, nil},
	{9, 5, "2026-05-11", "09:00", "Rash recheck", "Booked", nil, nil},
}

func resetDB() {
	dbMu.Lock()
	defer dbMu.Unlock()
	openDB()
	if _, err := DB.Exec(schema); err != nil {
		panic(err)
	}
	tx, _ := DB.Begin()
	ex := func(q string, a ...any) {
		if _, err := tx.Exec(q, a...); err != nil {
			panic(err.Error() + " in " + q)
		}
	}
	for _, u := range seedUsers {
		var spec, plan any
		var fee any
		if u.specialty != "" {
			spec, fee = u.specialty, u.fee
		}
		if u.plan != "" {
			plan = u.plan
		}
		ex("INSERT INTO users (username,name,role,password,specialty,fee_cents,plan) VALUES (?,?,?,?,?,?,?)",
			u.username, u.name, u.role, hashPassword(Password), spec, fee, plan)
	}
	for _, a := range seedAppts {
		ex("INSERT INTO appointments (patient_id,doctor_id,date,time,reason,status,notes,cancelled_by,created_on) VALUES (?,?,?,?,?,?,?,?,?)",
			a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], "2026-04-01")
	}
	for _, p := range [][]any{
		{6, 3, 12, "Amoxicillin 500 mg", 0, "2026-04-15"},
		{6, 3, 12, "Lisinopril 10 mg", 2, "2026-04-15"},
		{9, 3, nil, "Metformin 500 mg", 3, "2025-10-01"},
		{10, 4, 13, "Atorvastatin 20 mg", 1, "2026-04-22"},
		{7, 3, 14, "Cetirizine 10 mg", 2, "2026-04-10"},
	} {
		ex("INSERT INTO prescriptions (patient_id,doctor_id,appointment_id,drug,refills_left,issued_on) VALUES (?,?,?,?,?,?)", p...)
	}
	ex("INSERT INTO refill_requests (prescription_id,status,requested_on) VALUES (4,'Pending','2026-05-01')")
	for _, i := range [][]any{
		{7, 14, "Visit", 1200, 1200, "Paid", "2026-04-10"},
		{10, 13, "Visit", 1500, 0, "Open", "2026-04-22"},
		{6, 12, "Visit", 2400, 1000, "Open", "2026-04-15"},
	} {
		ex("INSERT INTO invoices (patient_id,appointment_id,kind,amount_cents,paid_cents,status,created_on) VALUES (?,?,?,?,?,?,?)", i...)
	}
	ex("INSERT INTO payments (invoice_id,amount_cents,recorded_by,paid_on) VALUES (1,1200,2,'2026-04-10'),(3,1000,2,'2026-04-15')")
	ex("INSERT INTO notifications (user_id,message,created_on) VALUES (4,'Refill requested: Atorvastatin 20 mg for Quinn Quade','2026-05-01')")
	if err := tx.Commit(); err != nil {
		panic(err)
	}
}
