# Courseway test guide
Start: `./run.sh [--bugs ID,ID|all]` (port 4201). Reset: `./run.sh --reset` or `curl -X POST localhost:4201/__reset`.
Clock: 2026-03-10. Password for every user: `Courseway!2026`.

## Seed at a glance
| Course | Instructor | Capacity | Prereq | Drop deadline | Seeded state |
|---|---|---|---|---|---|
| PY100 Python Foundations | ivan | 40 | - | 2026-01-31 | sam, sara, sol, sky, sid, tom Completed (certificates issued) |
| PY200 Data Structures in Python | ivan | 3 | PY100 | 2026-03-31 | sam, sara, sol Enrolled (3/3); waitlist sky #1, sid #2 |
| WEB110 Web Design Basics | iris | 25 | - | 2026-03-01 (passed) | sam, sara, sol, sky, suki, tom Enrolled |
| DATA130 Data Literacy | iris | 2 | - | 2026-04-10 | empty |

| Assignment | Course | Pts | Due | Released | Submissions |
|---|---|---|---|---|---|
| 1 Linked lists | PY200 | 40 | 02-25 | yes | sam 36, sara 40, sol 30 |
| 2 Binary search trees | PY200 | 20 | 03-06 | yes | sam 18; sol Submitted (#5, ungraded); sara missing |
| 3 HTML page skeleton | WEB110 | 20 | 02-20 | yes | sam 18 (#6), sara 20, sol 15, sky 12, suki 19; tom missing |
| 4 CSS layout | WEB110 | 30 | 03-08 | no | sam Graded 27 (#11, unreleased); sara Submitted 1 day late (#12) |
| 5 Accessible forms | WEB110 | 20 | 03-10 (today) | no | none |
| 6 Responsive images | WEB110 | 30 | 03-05 (late window closed 03-08) | no | none |
| 7 Final project | WEB110 | 50 | 04-15 | no | none |

Quizzes (WEB110, 10 pts, 2 attempts): HTML basics (sam 8 after 1 attempt; sara 6 then 10, kept 10, 2/2 used; sol 4),
CSS selectors (sara 6). Answer keys: HTML basics `A B C D A`, CSS selectors `B A C D A`.

Clean course grades, WEB110 (possible 40 = assignment 3 + both quizzes): sam 26 → 65% D, sara 36 → 90% A,
sol 19 → 47.5% F, sky 30% F, suki 47.5% F, tom 0% F. PY200 (possible 60): sam 90% A (eligible for certificate),
sara 66.7% D (missing assignment 2 → not eligible), sol 50% F.

## Stage tables (clean behaviour)
### Enrollment
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | suki | Enroll in DATA130 | Enrolled, seats 1/2 | - |
| 2 | tom | Join waitlist PY200 | Waitlisted #3, seats stay 3/3 | - |
| 3 | suki | Enroll in PY200 | - | 422 Prerequisite not met: complete PY100 first |
| 4 | sam | Enroll in PY100 | - | 422 already completed |
| 5 | sol | Drop PY200 | sol Dropped; sky Enrolled + notified; sid now #1 | - |
| 6 | sam | Drop WEB110 | - | 422 drop deadline passed |
| 7 | sid | Leave waitlist PY200 | Dropped, nobody promoted | - |

### Assignments and grading
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | sol | Submit Accessible forms (due today) | on time, 0% | - |
| 2 | sol | Submit CSS layout | 2 days late, 20% | - |
| 3 | iris | Grade sol's CSS layout 25 | final 20/30 | score 31 → 422 |
| 4 | sol | Submit Responsive images | - | 422 late window closed on 2026-03-08 |
| 5 | sam | Resubmit CSS layout (graded) | - | no form; POST → 422 already graded |
| 6 | sam | Open CSS layout / My grades | "Grade pending release" | - |
| 7 | iris | Release grades for CSS layout | Released; graded students notified; sam sees 27/30 | release twice → 422 |
| 8 | iris | Open /submissions/5 (PY200) | - | 403 |
| 9 | sol | Open /submissions/6 (sam's) | - | 403 |

### Quizzes, grades, certificates
| # | Actor | Action | Expected | Must refuse |
|---|---|---|---|---|
| 1 | sam | Retake HTML basics, score lower | kept score stays 8 | - |
| 2 | sara | Take HTML basics a 3rd time (POST /quizzes/1) | - | no form; POST → 422 all 2 attempts used |
| 3 | sam | My grades | WEB110 65% D (26 of 40) | - |
| 4 | sara | My grades | WEB110 90% A | - |
| 5 | ivan | PY200 gradebook → Issue certificate to Sam Ortiz | CW-PY200-0004, Completed | - |
| 6 | ivan | Issue certificate to Sara Malik | - | 422 no graded work for Binary search trees |
| 7 | ivan | Issue certificate to Sol Reyes | - | 422 below 60% |

## Bug matrix
| ID | Flow / stage | Bug | Trigger | Symptom | Difficulty | Family |
|---|---|---|---|---|---|---|
| EN01 | enrollment / enroll | Enrolls one over capacity | tom joins full PY200 | tom Enrolled, seats 4/3 | state comparison | validation |
| EN02 | enrollment / drop | Waitlist promotes newest | sol drops PY200 | sid Enrolled, sky still waiting | two roles | ordering |
| EN03 | enrollment / enroll | Prerequisite ignored | suki joins PY200 | suki Waitlisted instead of refused | negative test | validation |
| AS01 | assignments / submit | Due date counted late | sol submits Accessible forms | 1 day late, 10% | state comparison | calculation |
| AS02 | assignments / submit | Late window not enforced | sol submits Responsive images | accepted, 50% penalty | negative test | validation |
| AS03 | assignments / resubmit | Graded work resubmittable | POST /assignments/4/submit as sam | text replaced, old grade kept | negative test | state |
| AS04 | assignments / grade | Other instructor can grade | iris opens /submissions/5 | grade form shown and saved | two roles | authorization |
| AS05 | assignments / grade | Late penalty not applied | grade sol's 2-day-late CSS layout 25 | final 25 instead of 20 | state comparison | calculation |
| QZ01 | quizzes / attempt | Attempt limit ignored | POST /quizzes/1 as sara | 3rd attempt recorded | negative test | validation |
| QZ02 | quizzes / attempt | Latest score kept, not best | sam retakes worse | kept score drops | state comparison | calculation |
| GB01 | gradebook / course grade | Missing work ignored | sam My grades | 86.7% B instead of 65% D | state comparison | calculation |
| GB02 | gradebook / letter grade | Boundary off by one | sara My grades | 90% shows B | state comparison | calculation |
| GR01 | assignments / release grades | Unreleased grade visible | sam opens CSS layout | 27/30 shown before release | two roles | cross-view |
| CT01 | certificates / issue | Certificate with missing work | ivan issues to sara | CW-PY200-0005 issued | state comparison | validation |
| X01 | cross-cutting / view submission | Student reads others' work | sol opens /submissions/6 | sam's answer, score, feedback | negative test | authorization |

Note: GR01 is visible straight from the seed (sam's CSS layout is graded but unreleased).

## False-positive traps (clean behaviour that looks wrong)
- Admin (ada) can grade, release and issue certificates in every course: allowed.
- The Join waitlist button on a full course is expected; a full course does not refuse enrollment.
- Leaving a waitlist promotes nobody; only dropping an Enrolled seat does.
- WEB110 drop is refused because its deadline (2026-03-01) passed; PY200 drop is allowed.
- Sara's 1-day-late CSS layout carries a 10% penalty: correct.
- Unreleased assignments do not count toward the course grade, and ungraded or missing released work counts 0.
- Quiz retakes that score higher raise the kept score; that is the "best attempt" rule working.
- Sam can get a PY200 certificate (90%, everything graded); only Sara is blocked.
- Instructors see "Waiting to be graded" only for their own courses; admin sees all.

## Findings format (same as FlowBed)
`[{ "flow": "enrollment", "stage": "drop", "summary": "...", "evidence": "..." }]`. In clean mode a good run reports zero findings.
