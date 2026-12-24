# Clinicly
An outpatient clinic app (appointments, check-in, visits, prescriptions, refills, copay billing) with 13 switchable
logic bugs, built to score QA tools. Go (net/http, html/template, pure-Go SQLite). The first build downloads Go modules
(and Go 1.26 if your Go is older); after that nothing uses the network.

```bash
./run.sh                      # http://localhost:4301, clean (no bugs)
./run.sh --bugs BK01,BL02     # chosen bugs ("all" for every bug)
./run.sh --reset              # restore the seed data (or POST /__reset)
go run . selfcheck            # every bug fires alone, clean rules hold, all-bugs crawl has no 5xx
```
The clock is fixed at 2026-05-04 (`--now` to change it; the seed's dates assume the default).
Logins: every user's password is `Clinicly!2026` (test value). Users: `ada` admin; `rita` front desk; `grey`, `hart`,
`lin` doctors; `pat`, `paula`, `peter`, `priya`, `quinn`, `penny` patients.
- App brief for the QA tool (no bug info): `README_APP.md`
- Bug list and stage tables for the tester: `TEST_GUIDE.md`, machine-readable in `spec/bugs.json`
- Truth oracle (not linked): `/__truth/state?token=clinicly-truth`, `/__truth/bugs?token=clinicly-truth`

Bug switches live in `bugs.go`, and every bug is a single `on("ID")` check in `logic.go`.
