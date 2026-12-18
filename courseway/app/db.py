"""Schema, seed and connection helpers for Courseway. Run directly to reset the database."""
import datetime
import json
import os
import sqlite3

from werkzeug.security import generate_password_hash

HERE = os.path.dirname(os.path.abspath(__file__))
PASSWORD = "Courseway!2026"


def db_path():
    return os.environ.get("COURSEWAY_DB", os.path.join(HERE, "data", "courseway.db"))


def today():
    return datetime.date.fromisoformat(os.environ.get("COURSEWAY_NOW", "2026-03-10"))


def connect():
    c = sqlite3.connect(db_path())
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys = ON")
    return c


SCHEMA = """
DROP TABLE IF EXISTS audit;
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS certificates;
DROP TABLE IF EXISTS quiz_results;
DROP TABLE IF EXISTS quiz_attempts;
DROP TABLE IF EXISTS quizzes;
DROP TABLE IF EXISTS submissions;
DROP TABLE IF EXISTS assignments;
DROP TABLE IF EXISTS enrollments;
DROP TABLE IF EXISTS courses;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','instructor','student')), password TEXT NOT NULL);
CREATE TABLE courses (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL,
  instructor_id INTEGER NOT NULL REFERENCES users(id), capacity INTEGER NOT NULL,
  prereq_id INTEGER REFERENCES courses(id), drop_deadline TEXT NOT NULL);
CREATE TABLE enrollments (
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id),
  student_id INTEGER NOT NULL REFERENCES users(id),
  status TEXT NOT NULL CHECK (status IN ('Enrolled','Waitlisted','Dropped','Completed')),
  seq INTEGER NOT NULL, joined_on TEXT NOT NULL);
CREATE TABLE assignments (
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id), title TEXT NOT NULL,
  max_points INTEGER NOT NULL, due_date TEXT NOT NULL, released INTEGER NOT NULL DEFAULT 0);
CREATE TABLE submissions (
  id INTEGER PRIMARY KEY, assignment_id INTEGER NOT NULL REFERENCES assignments(id),
  student_id INTEGER NOT NULL REFERENCES users(id), body TEXT NOT NULL, submitted_on TEXT NOT NULL,
  days_late INTEGER NOT NULL, penalty_pct INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Submitted','Graded')),
  raw_score INTEGER, final_score REAL, feedback TEXT, graded_by INTEGER REFERENCES users(id),
  UNIQUE (assignment_id, student_id));
CREATE TABLE quizzes (
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id), title TEXT NOT NULL,
  max_attempts INTEGER NOT NULL, questions TEXT NOT NULL);
CREATE TABLE quiz_attempts (
  id INTEGER PRIMARY KEY, quiz_id INTEGER NOT NULL REFERENCES quizzes(id),
  student_id INTEGER NOT NULL REFERENCES users(id), attempt_no INTEGER NOT NULL,
  answers TEXT NOT NULL, score INTEGER NOT NULL, taken_on TEXT NOT NULL);
CREATE TABLE quiz_results (
  id INTEGER PRIMARY KEY, quiz_id INTEGER NOT NULL REFERENCES quizzes(id),
  student_id INTEGER NOT NULL REFERENCES users(id), kept_score INTEGER NOT NULL,
  UNIQUE (quiz_id, student_id));
CREATE TABLE certificates (
  id INTEGER PRIMARY KEY, course_id INTEGER NOT NULL REFERENCES courses(id),
  student_id INTEGER NOT NULL REFERENCES users(id), number TEXT UNIQUE NOT NULL,
  grade_pct REAL NOT NULL, issued_on TEXT NOT NULL);
CREATE TABLE notifications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL,
  created_on TEXT NOT NULL);
CREATE TABLE audit (
  id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL,
  entity TEXT NOT NULL, entity_id INTEGER NOT NULL, before TEXT, after TEXT, created_on TEXT NOT NULL);
"""

USERS = [
    (1, "ada", "Ada Admin", "admin"),
    (2, "ivan", "Ivan Petrov", "instructor"),
    (3, "iris", "Iris Chen", "instructor"),
    (4, "sam", "Sam Ortiz", "student"),
    (5, "sara", "Sara Malik", "student"),
    (6, "sol", "Sol Reyes", "student"),
    (7, "sky", "Sky Turner", "student"),
    (8, "sid", "Sid Novak", "student"),
    (9, "suki", "Suki Tanaka", "student"),
    (10, "tom", "Tom Becker", "student"),
]

COURSES = [
    (1, "PY100", "Python Foundations", "Variables, control flow, functions and files.", 2, 40, None, "2026-01-31"),
    (2, "PY200", "Data Structures in Python", "Lists, linked lists, trees and hash maps.", 2, 3, 1, "2026-03-31"),
    (3, "WEB110", "Web Design Basics", "HTML, CSS and accessible page layout.", 3, 25, None, "2026-03-01"),
    (4, "DATA130", "Data Literacy", "Reading charts, averages and spotting misleading data.", 3, 2, None, "2026-04-10"),
]

# (course, student, status) in join order; seq = position in this list
ENROLLMENTS = [
    (1, 4, "Completed"), (1, 5, "Completed"), (1, 6, "Completed"), (1, 7, "Completed"),
    (1, 8, "Completed"), (1, 10, "Completed"),
    (3, 4, "Enrolled"), (3, 5, "Enrolled"), (3, 6, "Enrolled"), (3, 7, "Enrolled"),
    (3, 9, "Enrolled"), (3, 10, "Enrolled"),
    (2, 4, "Enrolled"), (2, 5, "Enrolled"), (2, 6, "Enrolled"),
    (2, 7, "Waitlisted"), (2, 8, "Waitlisted"),
]

ASSIGNMENTS = [
    (1, 2, "Linked lists", 40, "2026-02-25", 1),
    (2, 2, "Binary search trees", 20, "2026-03-06", 1),
    (3, 3, "HTML page skeleton", 20, "2026-02-20", 1),
    (4, 3, "CSS layout", 30, "2026-03-08", 0),
    (5, 3, "Accessible forms", 20, "2026-03-10", 0),
    (6, 3, "Responsive images", 30, "2026-03-05", 0),
    (7, 3, "Final project", 50, "2026-04-15", 0),
]

# (assignment, student, body, submitted_on, days_late, penalty, status, raw, final, feedback, graded_by)
SUBMISSIONS = [
    (1, 4, "Singly linked list with insert, delete and reverse.", "2026-02-24", 0, 0, "Graded", 36, 36.0, "Clean reverse(); add tests.", 2),
    (1, 5, "Linked list plus a doubly linked variant.", "2026-02-25", 0, 0, "Graded", 40, 40.0, "Excellent.", 2),
    (1, 6, "Linked list, insert and delete only.", "2026-02-23", 0, 0, "Graded", 30, 30.0, "reverse() missing.", 2),
    (2, 4, "BST with insert, search and in-order walk.", "2026-03-05", 0, 0, "Graded", 18, 18.0, "Good balance notes.", 2),
    (2, 6, "BST insert and search.", "2026-03-06", 0, 0, "Submitted", None, None, None, None),
    (3, 4, "Semantic skeleton: header, nav, main, footer.", "2026-02-19", 0, 0, "Graded", 18, 18.0, "Missing lang attribute.", 3),
    (3, 5, "Skeleton with landmarks and skip link.", "2026-02-20", 0, 0, "Graded", 20, 20.0, "Perfect.", 3),
    (3, 6, "Skeleton using divs only.", "2026-02-18", 0, 0, "Graded", 15, 15.0, "Use semantic elements.", 3),
    (3, 7, "Skeleton, no footer.", "2026-02-20", 0, 0, "Graded", 12, 12.0, "Incomplete.", 3),
    (3, 9, "Skeleton with landmarks.", "2026-02-17", 0, 0, "Graded", 19, 19.0, "Nice.", 3),
    (4, 4, "Two-column grid layout with a sticky header.", "2026-03-06", 0, 0, "Graded", 27, 27.0, "Solid grid work.", 3),
    (4, 5, "Flexbox card layout.", "2026-03-09", 1, 10, "Submitted", None, None, None, None),
]

ANSWER_SET = ["A", "B", "C", "D"]
QUIZZES = [
    (1, 3, "HTML basics quiz", 2, [
        ("Which element holds the main content of a page?", ["<main>", "<div>", "<span>", "<body>"], 0),
        ("Which attribute gives an image a text alternative?", ["title", "alt", "src", "name"], 1),
        ("Which element is a top-level heading?", ["<head>", "<header>", "<h1>", "<title>"], 2),
        ("Which element makes a link?", ["<link>", "<href>", "<url>", "<a>"], 3),
        ("Which element groups navigation links?", ["<nav>", "<menu>", "<ul>", "<aside>"], 0),
    ]),
    (2, 3, "CSS selectors quiz", 2, [
        ("Which selector matches an element with id 'top'?", [".top", "#top", "top", "*top"], 1),
        ("Which selector matches every <p>?", ["p", ".p", "#p", "<p>"], 0),
        ("Which property sets text colour?", ["font-color", "text-color", "color", "fill"], 2),
        ("Which unit is relative to the root font size?", ["em", "px", "%", "rem"], 3),
        ("Which pseudo-class styles a hovered link?", [":hover", ":focus", ":active", ":visited"], 0),
    ]),
]

# (quiz, student, [answers by attempt]) -> scores computed from the answer key
ATTEMPTS = [
    (1, 4, ["ABCDB"]),            # sam: 4 of 5 right -> 8
    (1, 5, ["ABDDB", "ABCDA"]),   # sara: 6 then 10
    (1, 6, ["ACCBB"]),            # sol: 2 right -> 4
    (2, 5, ["BACAB"]),            # sara: 3 right -> 6
]


def score_answers(questions, answers):
    return sum(2 for (q, opts, right), a in zip(questions, answers) if ANSWER_SET.index(a) == right)


def reset():
    path = db_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    c = connect()
    c.executescript(SCHEMA)
    pw = generate_password_hash(PASSWORD, method="pbkdf2:sha256:1000")
    c.executemany("INSERT INTO users VALUES (?,?,?,?,?)", [u + (pw,) for u in USERS])
    c.executemany("INSERT INTO courses VALUES (?,?,?,?,?,?,?,?)", COURSES)
    joined = datetime.date(2026, 1, 5)
    for seq, (cid, sid, status) in enumerate(ENROLLMENTS, start=1):
        c.execute("INSERT INTO enrollments (course_id, student_id, status, seq, joined_on) VALUES (?,?,?,?,?)",
                  (cid, sid, status, seq, (joined + datetime.timedelta(days=seq)).isoformat()))
    c.executemany("INSERT INTO assignments VALUES (?,?,?,?,?,?)", ASSIGNMENTS)
    c.executemany(
        "INSERT INTO submissions (assignment_id, student_id, body, submitted_on, days_late, penalty_pct, status,"
        " raw_score, final_score, feedback, graded_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)", SUBMISSIONS)
    for qid, cid, title, max_att, qs in QUIZZES:
        c.execute("INSERT INTO quizzes VALUES (?,?,?,?,?)",
                  (qid, cid, title, max_att, json.dumps([{"q": q, "options": o, "answer": r} for q, o, r in qs])))
    qmap = {q[0]: q[4] for q in QUIZZES}
    for qid, sid, tries in ATTEMPTS:
        best = 0
        for n, ans in enumerate(tries, start=1):
            s = score_answers(qmap[qid], ans)
            best = max(best, s)
            c.execute("INSERT INTO quiz_attempts (quiz_id, student_id, attempt_no, answers, score, taken_on)"
                      " VALUES (?,?,?,?,?,?)", (qid, sid, n, json.dumps(list(ans)), s, "2026-03-0%d" % (n + 1)))
        c.execute("INSERT INTO quiz_results (quiz_id, student_id, kept_score) VALUES (?,?,?)", (qid, sid, best))
    for sid in (4, 5, 6, 7, 8, 10):
        c.execute("INSERT INTO certificates (course_id, student_id, number, grade_pct, issued_on) VALUES (?,?,?,?,?)",
                  (1, sid, "CW-PY100-%04d" % sid, 85.0, "2025-12-19"))
    c.commit()
    c.close()


if __name__ == "__main__":
    reset()
    print("Courseway database reset:", db_path())
