# Courseway
An online learning portal (courses, waitlists, assignments, quizzes, gradebook, certificates) with 15 switchable
logic bugs, built to score QA tools. Python 3.11+ and Flask. The first start creates `.venv`; after that nothing uses the network.

```bash
./run.sh                      # http://localhost:4201, clean (no bugs)
./run.sh --bugs EN02,GB01     # chosen bugs ("all" for every bug)
./run.sh --reset              # restore the seed data (or POST /__reset)
.venv/bin/python selfcheck.py # every bug fires alone, clean rules hold, all-bugs crawl has no 5xx
```
The clock is fixed at 2026-03-10 (`--now` to change it; the seed's due dates assume the default).
Logins: every user's password is `Courseway!2026` (test value). Users: `ada` admin; `ivan`, `iris` instructors;
`sam`, `sara`, `sol`, `sky`, `sid`, `suki`, `tom` students.
- App brief for the QA tool (no bug info): `README_APP.md`
- Bug list and stage tables for the tester: `TEST_GUIDE.md`, machine-readable in `spec/bugs.json`
- Truth oracle (not linked): `/__truth/state?token=courseway-truth`, `/__truth/bugs?token=courseway-truth`
Bug switches live in `app/bugs.py`, and every bug is a single `on("ID")` check in `app/logic.py`.
