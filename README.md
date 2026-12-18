# FlowBed
A small business app with switchable logic-flow bugs, built three times (PHP, Next.js, Python) to score QA tools.
Needs PHP 8.2+, Node 20+, Python 3.11+. First start installs dependencies; after that nothing uses the network.

```bash
./run.sh all                          # PHP :4101, Next.js :4102, Python :4103, no bugs
./run.sh python --bugs L01,P03        # one implementation with chosen bugs ("all" for every bug)
./run.sh all --reset                  # restore the seed data
(cd conformance && npm install && npx playwright install chromium)
npm run selfcheck -- --impl all       # every bug and every clean rule, in a real browser
npm run parity                        # identical truth dumps and pages across the three
npm run score -- --impl python findings.json
```
Logins and the bug list: `TEST_GUIDE.md`. Contract and rules: `spec/`.
The servers listen on all network interfaces, with public test passwords and an open `/__reset`: run them only on a trusted network.

## Courseway (second test bed)
An online learning portal with 15 switchable logic bugs, unrelated to the FlowBed flows. See `courseway/README.md`.
