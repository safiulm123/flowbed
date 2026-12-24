# Stockyard
A warehouse inventory app (receiving, bins, allocation, picking, shipping, transfers, cycle counts, returns, reorder
alerts) with 13 switchable logic bugs, built to score QA tools. Java 21+ with the JDK's built-in HTTP server and
SQLite over JDBC; no framework. The first start downloads the sqlite-jdbc jar into `lib/`; after that nothing uses the
network.

```bash
./run.sh                      # http://localhost:4501, clean (no bugs)
./run.sh --bugs AL01,PK02     # chosen bugs ("all" for every bug)
./run.sh --reset              # restore the seed data (or POST /__reset)
./run.sh --selfcheck          # every bug fires alone, clean rules hold, all-bugs crawl has no 5xx
```
The clock is fixed at 2026-09-07 (`--now` to change it). Logins: every user's password is `Stockyard!2026` (test
value). Users: `ada` admin; `mona` manager; `rex` clerk; `pia` picker; `sam` sales.
- App brief for the QA tool (no bug info): `README_APP.md`
- Bug list and stage tables for the tester: `TEST_GUIDE.md`, machine-readable in `spec/bugs.json`
- Truth oracle (not linked): `/__truth/state?token=stockyard-truth`, `/__truth/bugs?token=stockyard-truth`

Bug switches live in `src/Bugs.java`, and every bug is a single `on("ID")` check in `src/Logic.java`.
