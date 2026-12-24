package main

// The ONLY place planted bugs are switched. CLINICLY_BUGS=BK01,BL02 | all | unset (clean).

import (
	_ "embed"
	"encoding/json"
	"os"
	"strings"
	"sync"
)

//go:embed spec/bugs.json
var bugsJSON []byte

var (
	bugMu   sync.RWMutex
	allBugs []string
	active  = map[string]bool{}
)

func init() {
	var list []struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(bugsJSON, &list); err != nil {
		panic(err)
	}
	for _, b := range list {
		allBugs = append(allBugs, b.ID)
	}
	setBugs(os.Getenv("CLINICLY_BUGS"))
}

func setBugs(raw string) {
	bugMu.Lock()
	defer bugMu.Unlock()
	active = map[string]bool{}
	raw = strings.TrimSpace(raw)
	if strings.EqualFold(raw, "all") {
		for _, id := range allBugs {
			active[id] = true
		}
		return
	}
	for _, p := range strings.Split(raw, ",") {
		p = strings.ToUpper(strings.TrimSpace(p))
		for _, id := range allBugs {
			if id == p {
				active[id] = true
			}
		}
	}
}

func activeBugs() []string {
	bugMu.RLock()
	defer bugMu.RUnlock()
	out := []string{}
	for _, id := range allBugs {
		if active[id] {
			out = append(out, id)
		}
	}
	return out
}

func on(id string) bool {
	bugMu.RLock()
	defer bugMu.RUnlock()
	return active[id]
}
