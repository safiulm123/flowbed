package main

// Self-check: for every bug, run its trigger in clean mode (rule holds), with only that bug on (symptom shows)
// and with every OTHER bug on (rule still holds). Then crawl every page as every role with all bugs on (no 5xx).
// Uses a throwaway database. Run: go run . selfcheck

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
)

var srv *httptest.Server

type client struct{ h *http.Client }

func login(user string) *client {
	jar, _ := cookiejar.New(nil)
	h := &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	r, err := h.PostForm(srv.URL+"/login", url.Values{"username": {user}, "password": {Password}})
	if err != nil || r.StatusCode != 303 {
		panic("login failed for " + user)
	}
	r.Body.Close()
	return &client{h}
}

func (c *client) post(path string, kv ...string) int {
	v := url.Values{}
	for i := 0; i+1 < len(kv); i += 2 {
		v.Set(kv[i], kv[i+1])
	}
	r, err := c.h.PostForm(srv.URL+path, v)
	if err != nil {
		panic(err)
	}
	r.Body.Close()
	return r.StatusCode
}

func (c *client) get(path string) (int, string) {
	r, err := c.h.Get(srv.URL + path)
	if err != nil {
		panic(err)
	}
	defer r.Body.Close()
	b, _ := io.ReadAll(r.Body)
	return r.StatusCode, string(b)
}

func truth() map[string][]M {
	r, err := http.Get(srv.URL + "/__truth/state?token=" + truthToken)
	if err != nil {
		panic(err)
	}
	defer r.Body.Close()
	var out map[string][]M
	json.NewDecoder(r.Body).Decode(&out)
	return out
}

// find returns the first row of table whose fields match (numbers compare as text).
func find(table string, kv ...any) M {
	for _, r := range truth()[table] {
		ok := true
		for i := 0; i+1 < len(kv); i += 2 {
			if str(r[kv[i].(string)]) != str(kv[i+1]) {
				ok = false
			}
		}
		if ok {
			return r
		}
	}
	return nil
}

func count(table string, kv ...any) int {
	n := 0
	for _, r := range truth()[table] {
		ok := true
		for i := 0; i+1 < len(kv); i += 2 {
			if str(r[kv[i].(string)]) != str(kv[i+1]) {
				ok = false
			}
		}
		if ok {
			n++
		}
	}
	return n
}

func plain(html string) string {
	return strings.Join(strings.Fields(regexp.MustCompile(`<[^>]+>`).ReplaceAllString(html, " ")), " ")
}

type tcase struct {
	fn         func() any
	clean, bug any
}

func book3(c *client, doctor, date, tm, reason string) int {
	return c.post("/appointments/new", "doctor_id", doctor, "date", date, "time", tm, "reason", reason)
}

var cases = map[string]tcase{
	"BK01": {func() any {
		code := book3(login("priya"), "3", "2026-05-06", "10:00", "Flu again")
		return []any{code, count("appointments", "doctor_id", 3, "date", "2026-05-06", "time", "10:00", "status", "Booked")}
	}, []any{303, 1}, []any{422, 0}},
	"BK02": {func() any {
		code := book3(login("pat"), "3", "2026-05-09", "10:00", "Saturday visit")
		return []any{code, count("appointments", "date", "2026-05-09")}
	}, []any{422, 0}, []any{303, 1}},
	"BK03": {func() any {
		code := book3(login("quinn"), "3", "2026-05-07", "09:30", "Second opinion")
		return []any{code, count("appointments", "patient_id", 10, "date", "2026-05-07", "time", "09:30", "status", "Booked")}
	}, []any{422, 1}, []any{303, 2}},
	"CN01": {func() any {
		code := login("pat").post("/appointments/5/cancel")
		return []any{code, str(find("appointments", "id", 5)["status"]), count("invoices", "appointment_id", 5, "kind", "Late cancellation")}
	}, []any{303, "Cancelled", 1}, []any{303, "Cancelled", 0}},
	"RS01": {func() any {
		code := login("pat").post("/appointments/5/reschedule", "date", "2026-05-13", "time", "10:00")
		return []any{code, str(find("appointments", "id", 5)["date"])}
	}, []any{422, "2026-05-05"}, []any{303, "2026-05-13"}},
	"CI01": {func() any {
		code := login("rita").post("/appointments/7/checkin")
		return []any{code, str(find("appointments", "id", 7)["status"])}
	}, []any{422, "Booked"}, []any{303, "Checked in"}},
	"NS01": {func() any {
		code := book3(login("peter"), "3", "2026-05-12", "10:00", "Back pain again")
		return []any{code, count("appointments", "patient_id", 8, "status", "Booked")}
	}, []any{422, 0}, []any{303, 1}},
	"VS01": {func() any {
		c := login("grey")
		v, _ := c.get("/appointments/3")
		code := c.post("/appointments/3/complete", "notes", "Seen by the wrong doctor")
		return []any{v, code, str(find("appointments", "id", 3)["status"])}
	}, []any{403, 403, "Checked in"}, []any{403, 303, "Completed"}},
	"BL01": {func() any {
		login("hart").post("/appointments/3/complete", "notes", "Stable. Continue meds.")
		return str(find("invoices", "appointment_id", 3)["amount_cents"])
	}, "1500", "2250"},
	"BL02": {func() any {
		code := login("rita").post("/invoices/2/pay", "amount", "20.00")
		inv := find("invoices", "id", 2)
		return []any{code, str(inv["paid_cents"]), str(inv["status"])}
	}, []any{422, "0", "Open"}, []any{303, "2000", "Paid"}},
	"RX01": {func() any {
		code := login("pat").post("/prescriptions/1/refill")
		return []any{code, count("refill_requests", "prescription_id", 1)}
	}, []any{422, 0}, []any{303, 1}},
	"RX02": {func() any {
		code := login("priya").post("/prescriptions/3/refill")
		return []any{code, count("refill_requests", "prescription_id", 3)}
	}, []any{422, 0}, []any{303, 1}},
	"PV01": {func() any {
		code, body := login("pat").get("/appointments/7")
		return []any{code, strings.Contains(plain(body), "Mole check")}
	}, []any{403, false}, []any{200, true}},
}

func run(bugs string, fn func() any) any {
	setBugs(bugs)
	resetDB()
	sessMu.Lock()
	sessions = map[string]*session{}
	sessMu.Unlock()
	v := fn()
	b, _ := json.Marshal(v) // normalise numbers so expectations compare as JSON
	var out any
	json.Unmarshal(b, &out)
	return out
}

func norm(v any) any {
	b, _ := json.Marshal(v)
	var out any
	json.Unmarshal(b, &out)
	return out
}

func crawl() []string {
	setBugs("all")
	resetDB()
	pages := []string{"/", "/appointments", "/appointments/new", "/schedule", "/schedule?date=2026-05-09", "/schedule?date=bad",
		"/prescriptions", "/invoices", "/notifications", "/audit", "/appointments/999", "/invoices/999", "/nope"}
	for i := 1; i <= 16; i++ {
		pages = append(pages, fmt.Sprintf("/appointments/%d", i))
	}
	for i := 1; i <= 3; i++ {
		pages = append(pages, fmt.Sprintf("/invoices/%d", i))
	}
	var bad []string
	for _, u := range []string{"ada", "rita", "grey", "hart", "lin", "pat", "paula", "peter", "priya", "quinn", "penny"} {
		c := login(u)
		for _, p := range pages {
			if code, _ := c.get(p); code >= 500 {
				bad = append(bad, fmt.Sprintf("%s %s %d", u, p, code))
			}
		}
	}
	return bad
}

func selfcheck() int {
	dir, _ := os.MkdirTemp("", "clinicly")
	os.Setenv("CLINICLY_DB", filepath.Join(dir, "selfcheck.db"))
	os.Unsetenv("CLINICLY_NOW")
	srv = httptest.NewServer(routes())
	defer srv.Close()
	if len(cases) != len(allBugs) {
		fmt.Println("bugs.json and selfcheck disagree")
		return 1
	}
	fails := 0
	fmt.Printf("%-5s %-28s %-28s %s\n", "bug", "clean", "bug on", "result")
	for _, id := range allBugs {
		tc, ok := cases[id]
		if !ok {
			fmt.Println(id, "has no selfcheck case")
			fails++
			continue
		}
		var others []string
		for _, o := range allBugs {
			if o != id {
				others = append(others, o)
			}
		}
		clean := run("", tc.fn)
		buggy := run(id, tc.fn)
		oth := run(strings.Join(others, ","), tc.fn)
		pass := reflect.DeepEqual(clean, norm(tc.clean)) && reflect.DeepEqual(buggy, norm(tc.bug)) && reflect.DeepEqual(oth, norm(tc.clean))
		res := "PASS"
		if !pass {
			fails++
			res = fmt.Sprintf("FAIL (others-on: %v)", oth)
		}
		fmt.Printf("%-5s %-28s %-28s %s\n", id, fmt.Sprint(clean), fmt.Sprint(buggy), res)
	}
	bad := crawl()
	if len(bad) == 0 {
		fmt.Println("all-bugs crawl: PASS (no 5xx)")
	} else {
		fmt.Println("all-bugs crawl: FAIL", bad)
		fails++
	}
	if fails == 0 {
		fmt.Println("\nALL PASS")
		return 0
	}
	fmt.Printf("\n%d FAILURE(S)\n", fails)
	return 1
}
