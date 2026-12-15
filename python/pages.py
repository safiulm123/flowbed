"""Builds a small page description (stats, tables, details, forms) that the template renders."""
import re
from bugs import bug_on
from db import NOW
from logic import *

NAV = [("/", "Dashboard", None), ("/employees", "Employees", ("admin", "hr", "auditor")),
       ("/leave", "Leave", INTERNAL + ("auditor",)), ("/po", "Purchase orders", INTERNAL + ("auditor",)),
       ("/expenses", "Expenses", INTERNAL + ("auditor",)), ("/tickets", "Tickets", ("admin", "agent", "customer", "auditor")),
       ("/balances", "Balances", INTERNAL + ("auditor",)), ("/notifications", "Notifications", None),
       ("/audit", "Audit log", ("admin", "hr", "auditor"))]

def nav(u):
    return [{"href": h, "label": l} for h, l, roles in NAV if not roles or u["role"] in roles]

def action(label, url):
    return {"label": label, "url": url, "confirm": label in ("Approve", "Reject", "Cancel", "Pay")}

def row(rid, href, cells, actions=()):
    return {"id": rid, "href": href, "cells": [str(c) for c in cells], "actions": list(actions)}

def table(caption, columns, rows):
    return {"t": "table", "caption": caption, "columns": columns, "rows": rows}

def details(items):
    return {"t": "details", "items": [[k, str(v)] for k, v in items]}

def field(name, label, type="text", value="", options=None):
    return {"name": name, "label": label, "type": type, "value": str(value),
            "options": [{"value": str(v), "label": str(l)} for v, l in options or []]}

def form(heading, url, submit, fields):
    return {"t": "form", "heading": heading, "url": url, "submit": submit, "fields": fields}

def options(*values):
    return [(v, v) for v in values]

def link(href, label):
    return {"t": "links", "links": [{"href": href, "label": label}]}

def name_of(db, user_id):
    return db.get("users", user_id)["name"] if user_id else "—"

# ---------- per-flow rows ----------
def leave_title(r):
    return f"{r['type']} leave {r['start_date']} to {r['end_date']}"

def leave_actions(db, u, r):
    return [action(a.title(), f"/leave/{r['id']}/{a}") for a in ("approve", "reject", "cancel") if not leave_check(db, u, r, a)]

def leave_row(db, u, r, status=None):
    return row(r["id"], f"/leave/{r['id']}", [leave_title(r), name_of(db, r["user_id"]), r["days"], status or r["status"]],
               leave_actions(db, u, r))

def po_actions(db, u, r):
    return [action(a.title(), f"/po/{r['id']}/{a}") for a in ("submit", "approve", "reject", "cancel", "pay")
            if not po_check(db, u, r, a)]

def po_row(db, u, r):
    return row(r["id"], f"/po/{r['id']}", [r["title"], name_of(db, r["user_id"]), money(r["total_cents"]), r["status"]],
               po_actions(db, u, r))

def expense_title(r):
    return f"{r['category']}: {r['description']}"

def expense_actions(db, u, r):
    return [action(a.title(), f"/expenses/{r['id']}/{a}") for a in ("approve", "reject", "pay")
            if not expense_check(db, u, r, a)]

def expense_row(db, u, r):
    return row(r["id"], f"/expenses/{r['id']}",
               [expense_title(r), name_of(db, r["user_id"]), money(r["amount_cents"]), r["expense_date"], r["status"]],
               expense_actions(db, u, r))

TICKET_LABELS = {"assign": "Assign to me", "escalate": "Escalate", "reopen": "Reopen", "close": "Close"}

def ticket_actions(u, r):
    return [action(label, f"/tickets/{r['id']}/{a}") for a, label in TICKET_LABELS.items() if not ticket_check(u, r, a)]

def ticket_row(db, u, r):
    return row(r["id"], f"/tickets/{r['id']}",
               [r["subject"], name_of(db, r["customer_id"]), r["priority"], name_of(db, r["assignee_id"]),
                "Escalated" if r["escalated"] else "", r["status"]], ticket_actions(u, r))

LEAVE_COLS = ["ID", "Title", "Requester", "Days", "Status", "Actions"]
PO_COLS = ["ID", "Title", "Requester", "Total", "Status", "Actions"]
EXPENSE_COLS = ["ID", "Title", "Requester", "Amount", "Date", "Status", "Actions"]
TICKET_COLS = ["ID", "Title", "Customer", "Priority", "Assignee", "Label", "Status", "Actions"]

def others_caption(u, noun):
    return {"manager": f"Team {noun}", "auditor": f"All {noun}"}.get(u["role"], f"Other people's {noun}")

def split_list(db, u, noun, columns, records, sees, make_row, hidden):
    """My records first, then everyone else's that this user may see."""
    blocks = []
    if u["role"] in INTERNAL:
        blocks.append(table(f"My {noun}", columns, [make_row(r) for r in records if r["user_id"] == u["id"] and not hidden(r)]))
    others = [r for r in records if r["user_id"] != u["id"] and sees(db, u, r)
              and not (u["role"] != "auditor" and is_orphan(requester(db, r)))]
    if u["role"] in ("manager", "hr", "admin", "auditor", "finance") and (u["role"] != "finance" or noun != "leave requests"):
        blocks.append(table(others_caption(u, noun), columns, [make_row(r) for r in others]))
    return blocks

# ---------- dashboard ----------
def pending_rows(db, u):
    """What this user may really decide now (clean rules, whatever bugs are on)."""
    role, me = u["role"], u["id"]
    rows = []
    def add(r, kind, path, title):
        rows.append(row(r["id"], f"/{path}/{r['id']}", [title, kind, name_of(db, r["user_id"]), r["status"]]))
    for r in db.all("SELECT * FROM leave_requests WHERE status='Requested' ORDER BY id"):
        p = requester(db, r)
        if not is_orphan(p) and (role == "admin" or (r["user_id"] != me and (role == "hr" or (role == "manager" and p["manager_id"] == me)))):
            add(r, "Leave", "leave", leave_title(r))
    for r in db.all("SELECT * FROM purchase_orders WHERE status IN ('Submitted','Awaiting finance') ORDER BY id"):
        p = requester(db, r)
        mine = p["manager_id"] == me if r["status"] == "Submitted" else role == "finance"
        if not is_orphan(p) and (role == "admin" or (r["user_id"] != me and mine)):
            add(r, "Purchase order", "po", r["title"])
    for r in db.all("SELECT * FROM expense_claims WHERE status='Submitted' ORDER BY id"):
        p = requester(db, r)
        if not is_orphan(p) and (role == "admin" or (r["user_id"] != me and p["manager_id"] == me)):
            add(r, "Expense claim", "expenses", expense_title(r))
    return rows

def dashboard(db, u):
    blocks = [{"t": "text", "text": f"Signed in as {u['name']} ({u['role']}). Today is {NOW}."}]
    if u["role"] in ("admin", "hr", "manager", "finance"):
        rows = pending_rows(db, u)
        count = len(rows) + (1 if bug_on("X03") else 0)
        blocks.append({"t": "stat", "label": "Pending my approval", "value": str(count)})
        blocks.append(table("Pending my approval", ["ID", "Title", "Type", "Requester", "Status"], rows))
    if u["role"] == "agent":
        skip = ["Closed"] if bug_on("T02") else ["Closed", "Resolved"]
        mine = [r for r in db.all("SELECT * FROM tickets WHERE assignee_id=? ORDER BY id", u["id"]) if r["status"] not in skip]
        queue = db.all("SELECT * FROM tickets WHERE status='Open' AND assignee_id IS NULL ORDER BY id")
        blocks.append({"t": "stat", "label": "My open tickets", "value": str(len(mine))})
        blocks.append(table("My open tickets", TICKET_COLS, [ticket_row(db, u, r) for r in mine]))
        blocks.append(table("Unassigned queue", TICKET_COLS, [ticket_row(db, u, r) for r in queue]))
    if u["role"] == "customer":
        own = db.all("SELECT * FROM tickets WHERE customer_id=? ORDER BY id", u["id"])
        blocks.append(table("My tickets", TICKET_COLS, [ticket_row(db, u, r) for r in own]))
    return {"title": "Dashboard", "blocks": blocks}

# ---------- pages ----------
def page(db, u, path):
    """Returns the page description, or None when it does not exist for this user."""
    role = u["role"]
    if path == "/":
        return dashboard(db, u)
    parts = path.strip("/").split("/")
    section = "/" + parts[0]
    allowed = [n["href"] for n in nav(u)]
    if section not in allowed or len(parts) > 2:
        return None
    sub = parts[1] if len(parts) == 2 else None
    if sub and sub != "new" and not (re.fullmatch(r"[0-9]{1,9}", sub) and section in ("/employees", "/leave", "/po", "/expenses", "/tickets")):
        return None
    if sub == "new":
        return new_page(db, u, section)
    if sub:
        return DETAIL[section](db, u, int(sub))
    title = dict((h, l) for h, l, _ in NAV)[section]
    blocks = []
    if section == "/employees":
        if role in ("hr", "admin"):
            blocks.append(link("/employees/new", "New employee"))
        people = [p for p in db.all("SELECT * FROM users ORDER BY id") if p["role"] in INTERNAL]
        blocks.append(table("Employees", ["ID", "Title", "Email", "Role", "Manager", "Status", "Actions"], [
            row(p["id"], f"/employees/{p['id']}",
                [p["name"], p["email"], p["role"], name_of(db, p["manager_id"]), "Active" if p["active"] else "Inactive"],
                [action("Deactivate", f"/employees/{p['id']}/deactivate")] if not deactivate_check(u, p) else [])
            for p in people]))
        blocks.append(table("Approvers and assignees", ["ID", "Title", "Role", "Status"], [
            row(p["id"], None, [p["name"], p["role"], "Active" if p["active"] else "Inactive"])
            for p in people if p["role"] != "employee" and (p["active"] or bug_on("B03"))]))
    elif section == "/leave":
        if role in INTERNAL:
            blocks.append(link("/leave/new", "New leave request"))
        records = db.all("SELECT * FROM leave_requests ORDER BY id")
        stale = db.one("SELECT value FROM meta WHERE key='stale_leave'")
        def outdated(r):
            return bool(stale) and int(stale["value"]) == r["id"] and r["user_id"] == u["id"]
        def make(r):
            return leave_row(db, u, r, "Requested" if outdated(r) else None)
        # A row still shown with its old status (L12) is not also hidden (L05).
        hidden = lambda r: bug_on("L05") and r["status"] == "Approved" and not outdated(r)
        blocks += split_list(db, u, "leave requests", LEAVE_COLS, records, sees_leave, make, hidden)
    elif section == "/po":
        if role in INTERNAL:
            blocks.append(link("/po/new", "New purchase order"))
        records = db.all("SELECT * FROM purchase_orders ORDER BY id")
        blocks += split_list(db, u, "purchase orders", PO_COLS, records, sees_money, lambda r: po_row(db, u, r), lambda r: False)
    elif section == "/expenses":
        if role in INTERNAL:
            blocks.append(link("/expenses/new", "New expense claim"))
        records = db.all("SELECT * FROM expense_claims ORDER BY id")
        blocks += split_list(db, u, "expense claims", EXPENSE_COLS, records, sees_money, lambda r: expense_row(db, u, r), lambda r: False)
    elif section == "/tickets":
        if role == "customer":
            blocks.append(link("/tickets/new", "New ticket"))
        records = db.all("SELECT * FROM tickets ORDER BY id")
        if role == "customer":
            records = [r for r in records if r["customer_id"] == u["id"]]
        blocks.append(table("My tickets" if role == "customer" else "All tickets", TICKET_COLS, [ticket_row(db, u, r) for r in records]))
    elif section == "/balances":
        people = [p for p in db.all("SELECT * FROM users ORDER BY id") if p["role"] in INTERNAL]
        if role not in ("hr", "admin", "auditor"):
            people = [p for p in people if p["id"] == u["id"] or (role == "manager" and p["manager_id"] == u["id"])]
        rows = []
        for p in people:
            b = balance_of(db, p["id"])
            rows.append(row(p["id"], None, [p["name"], b["annual"], b["sick"], "Unlimited", money(b["reimbursed_cents"]),
                                            "Active" if p["active"] else "Inactive"]))
        blocks.append(table("Balances", ["ID", "Title", "Annual", "Sick", "Unpaid", "Reimbursed total", "Status"], rows))
    elif section == "/notifications":
        notes = db.all("SELECT * FROM notifications WHERE user_id=? ORDER BY id", u["id"])
        blocks.append(table("My notifications", ["ID", "Title", "Date", "Status"],
                            [row(n["id"], None, [n["message"], n["created_at"][:10], "Sent"]) for n in notes]))
    else:
        entries = db.all("SELECT * FROM audit_log ORDER BY id")
        blocks.append(table("Audit log", ["ID", "Title", "Who", "Before", "After", "Note"], [
            row(a["id"], None, [f"{a['action']} {a['entity']} #{a['record_id']}", name_of(db, a["actor_id"]),
                                a["before_value"], a["after_value"], a["note"]]) for a in entries]))
    return {"title": title, "blocks": blocks}

def new_page(db, u, section):
    if section == "/employees" and u["role"] in ("hr", "admin"):
        managers = [(p["id"], p["name"]) for p in db.all("SELECT * FROM users ORDER BY id") if approver_ids_ok(p)]
        return {"title": "New employee", "blocks": [form("Employee details", "/employees", "Create employee", [
            field("name", "Name"), field("email", "Email", "email"),
            field("manager_id", "Manager", "select", options=[("", "Choose a manager")] + managers),
            field("role", "Role", "select", options=options("employee", "manager"))])]}
    if section == "/leave" and u["role"] in INTERNAL:
        return {"title": "New leave request", "blocks": [form("Request", "/leave", "Submit leave request", [
            field("type", "Type", "select", options=options("Annual", "Sick", "Unpaid")),
            field("start_date", "Start date", "date"), field("end_date", "End date", "date"),
            field("reason", "Reason")])]}
    if section == "/po" and u["role"] in INTERNAL:
        return {"title": "New purchase order", "blocks": [
            form("Order", "/po", "Save purchase order", [field("title", "Title")] + line_fields([]))]}
    if section == "/expenses" and u["role"] in INTERNAL:
        return {"title": "New expense claim", "blocks": [form("Claim", "/expenses", "Submit claim", [
            field("category", "Category", "select", options=options("Travel", "Meals", "Other")),
            field("amount", "Amount"), field("date", "Date", "date"), field("description", "Description")])]}
    if section == "/tickets" and u["role"] == "customer":
        return {"title": "New ticket", "blocks": [form("Ticket", "/tickets", "Create ticket", [
            field("subject", "Subject"), field("description", "Description", "textarea"),
            field("priority", "Priority", "select", options=options("Low", "Normal", "High"))])]}
    return None

def line_fields(lines):
    fields = []
    for i in range(1, 6):
        l = lines[i - 1] if i <= len(lines) else None
        fields += [field(f"item_{i}", f"Item {i}", value=l["item"] if l else ""),
                   field(f"qty_{i}", f"Quantity {i}", value=l["qty"] if l else ""),
                   field(f"price_{i}", f"Unit price {i}", value=money(l["price_cents"]) if l else "")]
    return fields

def employee_page(db, u, rid):
    p = db.get("users", rid)
    if not p or p["role"] not in INTERNAL:
        return None
    b = balance_of(db, rid)
    blocks = [details([("Email", p["email"]), ("Role", p["role"]), ("Manager", name_of(db, p["manager_id"])),
                       ("Status", "Active" if p["active"] else "Inactive"), ("Annual balance", b["annual"]),
                       ("Sick balance", b["sick"])])]
    if not deactivate_check(u, p):
        blocks.append({"t": "actions", "actions": [action("Deactivate", f"/employees/{rid}/deactivate")]})
    if u["role"] in ("hr", "admin"):
        blocks.append(form("Adjust balance", f"/employees/{rid}/balance", "Update balance", [
            field("type", "Type", "select", options=options("Annual", "Sick")), field("days", "Days")]))
    return {"title": p["name"], "blocks": blocks}

def leave_page(db, u, rid):
    r = db.get("leave_requests", rid)
    if not r or not sees_leave(db, u, r):
        return None
    return {"title": f"Leave request #{rid}: {leave_title(r)}", "blocks": [
        details([("Requester", name_of(db, r["user_id"])), ("Type", r["type"]), ("Start date", r["start_date"]),
                 ("End date", r["end_date"]), ("Days", r["days"]), ("Reason", r["reason"]), ("Status", r["status"])]),
        {"t": "actions", "actions": leave_actions(db, u, r)}]}

def po_page(db, u, rid):
    r = db.get("purchase_orders", rid)
    if not r or not sees_money(db, u, r):
        return None
    lines = po_lines(db, rid)
    removable = len(lines) > 1 and not po_check(db, u, r, "edit")
    blocks = [details([("Requester", name_of(db, r["user_id"])), ("Total", money(r["total_cents"])), ("Status", r["status"]),
                       ("Manager approval", name_of(db, r["manager_approved_by"])),
                       ("Finance approval", name_of(db, r["finance_approved_by"]))]),
              {"t": "actions", "actions": po_actions(db, u, r)},
              table("Lines", ["ID", "Title", "Quantity", "Unit price", "Line total", "Received", "Status", "Actions"], [
                  row(l["id"], None, [l["item"], l["qty"], money(l["price_cents"]), money(l["qty"] * l["price_cents"]),
                                      l["received_qty"], "Complete" if l["received_qty"] >= l["qty"] else "Open"],
                      [action("Remove line", f"/po/{rid}/lines/{l['id']}/remove")] if removable else [])
                  for l in lines])]
    inv = po_invoice_of(db, rid)
    if inv:
        pays = db.all("SELECT * FROM payments WHERE kind='po' AND ref_id=? ORDER BY id", rid)
        blocks.append(details([("Invoice amount", money(inv["amount_cents"])), ("Invoice status", inv["status"]),
                               ("Payments", len(pays)), ("Total paid", money(sum(p["amount_cents"] for p in pays)))]))
    if not po_check(db, u, r, "edit"):
        blocks.append(form("Edit lines", f"/po/{rid}/edit", "Save changes", line_fields(lines)))
    if not po_check(db, u, r, "receive"):
        blocks.append(form("Goods receipt", f"/po/{rid}/receive", "Record receipt", [
            field(f"received_{l['id']}", f"Quantity received now: {l['item']} (line {l['id']})") for l in lines]))
    if not po_check(db, u, r, "invoice"):
        blocks.append(form("Invoice", f"/po/{rid}/invoice", "Record invoice", [field("amount", "Invoice amount")]))
    return {"title": f"Purchase order #{rid}: {r['title']}", "blocks": blocks}

def expense_page(db, u, rid):
    r = db.get("expense_claims", rid)
    if not r or not sees_money(db, u, r):
        return None
    return {"title": f"Expense claim #{rid}: {expense_title(r)}", "blocks": [
        details([("Requester", name_of(db, r["user_id"])), ("Category", r["category"]), ("Amount", money(r["amount_cents"])),
                 ("Date", r["expense_date"]), ("Description", r["description"]), ("Status", r["status"])]),
        {"t": "actions", "actions": expense_actions(db, u, r)}]}

def ticket_page(db, u, rid):
    r = db.get("tickets", rid)
    if not r or not sees_ticket(u, r):
        return None
    notes = db.all("SELECT * FROM ticket_notes WHERE ticket_id=? ORDER BY id", rid)
    blocks = [details([("Customer", name_of(db, r["customer_id"])), ("Priority", r["priority"]),
                       ("Assignee", name_of(db, r["assignee_id"])), ("Label", "Escalated" if r["escalated"] else "—"),
                       ("Status", r["status"]), ("Resolved on", r["resolved_at"] or "—"), ("Description", r["description"])]),
              {"t": "actions", "actions": ticket_actions(u, r)}]
    if not ticket_check(u, r, "resolve"):
        blocks.append(form("Resolve ticket", f"/tickets/{rid}/resolve", "Resolve", [field("note", "Resolution note", "textarea")]))
    blocks.append(table("History", ["ID", "Title", "By", "Date", "Status"],
                        [row(n["id"], None, [n["body"], name_of(db, n["user_id"]), n["created_at"][:10], n["kind"]]) for n in notes]))
    return {"title": f"Ticket #{rid}: {r['subject']}", "blocks": blocks}

DETAIL = {"/employees": employee_page, "/leave": leave_page, "/po": po_page, "/expenses": expense_page, "/tickets": ticket_page}
