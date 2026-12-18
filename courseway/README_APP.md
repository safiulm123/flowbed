# About the app
Courseway is an online learning portal. Students browse a course catalog, enroll (or join a waitlist), submit
assignments, take quizzes, follow their grades and earn certificates. Instructors manage their own courses, grade
work, release grades and issue certificates. It is a test bed that exists to score QA tools. Logic bugs can be switched
on, and clean mode has none. The app's clock is fixed at 2026-03-10 by default. It runs at http://localhost:4201.

# Roles
- Admin: can do everything an instructor can, in every course. Creates courses. Reads the audit log. Cannot enroll.
- Instructor: sees the roster, waitlist, submissions, quiz results and gradebook of the courses they teach only. Creates
  assignments, grades and regrades submissions, releases grades, issues certificates. Cannot see or grade
  coursework in other instructors' courses.
- Student: browses the catalog, enrolls, drops, joins or leaves waitlists, submits assignments, takes quizzes, sees own
  grades, submissions and certificates only.

Seeded users, roles only (password `Courseway!2026` for all):
- ada: Admin
- ivan: Instructor (PY100, PY200)
- iris: Instructor (WEB110, DATA130)
- sam, sara, sol, sky, sid, suki, tom: Student

# Records and their statuses
- Enrollment: Enrolled | Waitlisted -> Dropped; Enrolled -> Completed (when a certificate is issued). Completed is final.
- Submission: Submitted -> Graded. Regrading keeps it Graded.
- Assignment grades: Not released -> Released (one way).
- Quiz attempt: no status; each quiz keeps one "kept score" per student.
- Certificate, notification and audit entry: no statuses.

# Flows
## Enroll in a course
1. A student opens a course and presses Enroll. If the course has a prerequisite, the student must have Completed it;
   otherwise the action is refused.
2. If fewer students are Enrolled than the capacity, the student is Enrolled. Otherwise they are Waitlisted, and their
   position is their place in join order.
3. A student cannot enroll twice in a course (Enrolled, Waitlisted or Completed).

## Drop a course / leave a waitlist
1. An Enrolled student may drop on or before the course's drop deadline (status Dropped). After the deadline the
   drop is refused.
2. When an Enrolled student drops, the student at waitlist position 1 (who joined earliest) is Enrolled and notified.
3. A Waitlisted student may leave the waitlist at any time; nobody is promoted.

## Submit an assignment
1. An Enrolled student submits a text answer (status Submitted).
2. Submitting on or before the due date is on time. Each day after the due date costs 10% of the score. Submissions more
   than 3 days after the due date are refused.
3. The student may resubmit until the work is Graded; a resubmission replaces the answer and recomputes lateness.
   Graded work cannot be changed.

## Grade and release
1. The course instructor (or Admin) grades a submission with a whole-number score from 0 to the assignment's max
   points and optional feedback (status Graded). Final score = score minus the late penalty.
2. Students see "Grade pending release" until the instructor presses Release grades for that assignment. Release
   notifies every graded student. Grades given after release notify the student at once.

## Take a quiz
1. An Enrolled student answers every question (2 points each). Each quiz allows 2 attempts; a further attempt is refused.
2. The kept score is the best attempt.

## Course grade
1. Course grade = points earned ÷ points possible, over released assignments and all quizzes of the course. Missing or
   ungraded work counts as 0. Shown to the student (My grades) and the instructor (Gradebook), with one decimal.
2. Letters: A 90 and above, B 80 and above, C 70 and above, D 60 and above, F below 60.

## Certificate
1. The course instructor (or Admin) issues a certificate to an Enrolled student whose course grade is at least 60%
   and who has graded work for every assignment of the course. The enrollment becomes Completed, a certificate
   number CW-<code>-<student id> is created, and the student is notified. Otherwise the action is refused.

# Rules
- Permission failures answer 403, state or validation failures answer 422. A refused action changes nothing.
- Students can only see their own submissions and grades. Instructors can only act in their own courses.
- Every state change writes an audit entry (who, what, record, before/after).
