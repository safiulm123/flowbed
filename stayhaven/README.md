# Stayhaven
A small hotel app (availability, bookings with deposits, cancellation refunds, check-in/out, extras, housekeeping,
loyalty points) with 13 switchable logic bugs, built to score QA tools. Ruby, Sinatra, ERB and SQLite. The first start
installs gems into `vendor/bundle`; after that nothing uses the network.

```bash
./run.sh                                 # http://localhost:4401, clean (no bugs)
./run.sh --bugs AV01,CO01                # chosen bugs ("all" for every bug)
./run.sh --reset                         # restore the seed data (or POST /__reset)
bundle exec ruby selfcheck.rb            # every bug fires alone, clean rules hold, all-bugs crawl has no 5xx
```
The clock is fixed at 2026-07-14 (`--now` to change it; the seed's dates assume the default).
Logins: every user's password is `Stayhaven!2026` (test value). Users: `ada` admin; `fred` front desk; `hilda`
housekeeping; `gina`, `gus`, `gwen`, `gil`, `gemma` guests.
- App brief for the QA tool (no bug info): `README_APP.md`
- Bug list and stage tables for the tester: `TEST_GUIDE.md`, machine-readable in `spec/bugs.json`
- Truth oracle (not linked): `/__truth/state?token=stayhaven-truth`, `/__truth/bugs?token=stayhaven-truth`

Bug switches live in `app/bugs.rb`, and every bug is a single `on("ID")` check in `app/logic.rb`.
