"""Business rules. Every *_check returns None when allowed, else (status, message); buttons and POSTs share them."""
import datetime, json, re
from bugs import bug_on
from db import NOW, STAMP, SPEC

MSG = json.loads((SPEC / "messages.json").read_text())
LIMITS = {"Travel": 50000, "Meals": 15000, "Other": 10000}
INTERNAL = ("admin", "hr", "manager", "employee", "finance", "agent")

class Refuse(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message

def no(key, code=403, **kw):
    return (code, MSG[key].format(**kw))

def bad(key, **kw):
    return Refuse(422, MSG[key].format(**kw))

def require(problem):
    if problem:
        raise Refuse(*problem)

def money(cents):
    return f"{cents // 100}.{cents % 100:02d}"

# ---------- input ----------
def text(form, name, label):
    value = str(form.get(name, "")).replace("\r\n", "\n").strip(" \t\r\n")
    if not value:
        raise bad("required", field=label)
    return value[:200]

def choice(form, name, label, options):
    value = str(form.get(name, ""))
    if value not in options:
        raise bad("bad_choice", field=label)
    return value

def date(form, name):
    value = str(form.get(name, ""))
    try:
        if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
            raise ValueError
        return datetime.date.fromisoformat(value)
    except ValueError:
        raise bad("bad_date")

def amount(value):
    m = re.fullmatch(r"([0-9]{1,7})(?:\.([0-9]{1,2}))?", str(value).strip(" \t\r\n"))
    cents = int(m[1]) * 100 + int((m[2] or "").ljust(2, "0")) if m else 0
    if cents <= 0:
        raise bad("bad_amount")
    return cents

def whole(value, label):
    value = str(value).strip(" \t\r\n")
    if not re.fullmatch(r"[0-9]{1,6}", value):
        raise bad("bad_number", field=label)
    return int(value)

# ---------- shared ----------
def requester(db, r):
    return db.get("users", r["user_id"])

def audit(db, u, action, entity, record_id, before, after):
    override = u["role"] == "admin" and action in ("approve", "reject")
    if override and bug_on("X02"):
        return
    db.insert("audit_log", actor_id=u["id"], action=action, entity=entity, record_id=record_id,
              before_value=before, after_value=after, note="override" if override else "", created_at=STAMP)

def notify(db, user_id, approved, thing, record_id):
    if not approved and bug_on("X04"):
        return
    message = MSG["n_approved" if approved else "n_rejected"].format(thing=thing, id=record_id)
    db.insert("notifications", user_id=user_id, message=message, created_at=STAMP)

def is_orphan(person):
    return bug_on("B02") and person["role"] in ("employee", "manager") and person["manager_id"] is None

# ---------- visibility ----------
def sees_leave(db, u, r):
    if r["user_id"] == u["id"] or u["role"] in ("hr", "admin", "auditor"):
        return True
    return u["role"] == "manager" and (requester(db, r)["manager_id"] == u["id"] or bug_on("L10"))

def sees_money(db, u, r):  # purchase orders and expense claims
    return (r["user_id"] == u["id"] or u["role"] in ("finance", "admin", "auditor")
            or requester(db, r)["manager_id"] == u["id"])

def sees_ticket(u, r):
    if u["role"] == "customer":
        return r["customer_id"] == u["id"] or bug_on("T04")
    return u["role"] in ("agent", "admin", "auditor")

# ---------- leave ----------
def leave_check(db, u, r, action):
    if action == "cancel":
        if r["user_id"] != u["id"]:
            return no("forbidden")
        return None if r["status"] in ("Requested", "Approved") else no("wrong_state", 422, status=r["status"])
    own = r["user_id"] == u["id"]
    if u["role"] == "auditor":
        if not bug_on("X01"):
            return no("read_only")
    elif u["role"] == "admin":
        pass
    elif own:
        if not (bug_on("L03") and u["role"] == "manager"):
            return no("own_request")
    elif u["role"] == "hr":
        pass
    elif not (u["role"] == "manager" and (requester(db, r)["manager_id"] == u["id"] or bug_on("L10"))):
        return no("forbidden")
    again = action == "approve" and r["status"] == "Approved" and bug_on("L04")
    return None if r["status"] == "Requested" or again else no("wrong_state", 422, status=r["status"])

def balance_of(db, user_id):
    return db.one("SELECT * FROM balances WHERE user_id=?", user_id)

def leave_days(start, end):
    days = [start + datetime.timedelta(i) for i in range((end - start).days + 1)]
    return len(days) if bug_on("L11") else sum(d.weekday() < 5 for d in days)

def leave_create(db, u, form):
    if u["role"] not in INTERNAL:
        raise Refuse(403, MSG["forbidden"])
    kind = choice(form, "type", "Type", ("Annual", "Sick", "Unpaid"))
    start, end = date(form, "start_date"), date(form, "end_date")
    if end < start and not bug_on("L07"):
        raise bad("end_before_start")
    if (end - start).days > 366:
        raise bad("insufficient_balance")
    days = leave_days(start, end)
    if days == 0 and end >= start:
        raise bad("no_working_days")
    reason = text(form, "reason", "Reason")
    if not bug_on("L09") and db.one(
            "SELECT 1 AS x FROM leave_requests WHERE user_id=? AND status IN ('Requested','Approved') "
            "AND start_date<=end_date AND start_date<=? AND end_date>=?", u["id"], end.isoformat(), start.isoformat()):
        raise bad("overlap")
    if kind != "Unpaid" and not bug_on("L08"):
        pending = db.one("SELECT COALESCE(SUM(days),0) AS n FROM leave_requests WHERE user_id=? AND type=? AND status='Requested'",
                         u["id"], kind)["n"]
        if days > balance_of(db, u["id"])[kind.lower()] - pending:
            raise bad("insufficient_balance")
    if not (kind == "Sick" and bug_on("L13")):
        rid = db.insert("leave_requests", user_id=u["id"], type=kind, start_date=start.isoformat(), end_date=end.isoformat(),
                        days=days, reason=reason, status="Requested", created_at=STAMP)
        audit(db, u, "create", "leave", rid, "", "Requested")
    return MSG["leave_saved"], "/leave"

def leave_act(db, u, rid, action):
    r = record(db, "leave_requests", rid)
    require(leave_check(db, u, r, action))
    bal = balance_of(db, r["user_id"])
    column = None if r["type"] == "Unpaid" else r["type"].lower()
    if action == "approve":
        deduct = 0 if not column or bug_on("L01") else r["days"]
        if deduct and r["status"] == "Requested" and deduct > bal[column] and not bug_on("L08"):
            raise bad("insufficient_balance")
        if deduct:
            db.update("balances", bal["id"], **{column: bal[column] - deduct})
        db.update("leave_requests", rid, status="Approved", deducted_days=r["deducted_days"] + deduct, decided_by=u["id"])
        notify(db, r["user_id"], True, "leave request", rid)
        if bug_on("L12"):
            db.run("INSERT INTO meta (key,value) VALUES ('stale_leave',?)", str(rid))
        after = "Approved"
    elif action == "reject":
        if column and bug_on("L02"):
            db.update("balances", bal["id"], **{column: bal[column] - r["days"]})
        db.update("leave_requests", rid, status="Rejected", decided_by=u["id"])
        notify(db, r["user_id"], False, "leave request", rid)
        after = "Rejected"
    else:
        if column and r["deducted_days"] and not bug_on("L06"):
            db.update("balances", bal["id"], **{column: bal[column] + r["deducted_days"]})
            db.update("leave_requests", rid, deducted_days=0)
        db.update("leave_requests", rid, status="Cancelled")
        after = "Cancelled"
    audit(db, u, action, "leave", rid, r["status"], after)
    return MSG["leave_" + action].format(id=rid), "/leave"

# ---------- purchase orders ----------
def po_lines(db, po_id):
    return db.all("SELECT * FROM po_lines WHERE po_id=? ORDER BY id", po_id)

def po_invoice_of(db, po_id):
    return db.one("SELECT * FROM invoices WHERE po_id=?", po_id)

def po_check(db, u, r, action):
    own = r["user_id"] == u["id"]
    status = r["status"]
    wrong = no("wrong_state", 422, status=status)
    if action in ("approve", "reject"):
        manages = requester(db, r)["manager_id"] == u["id"]
        finance = u["role"] == "finance"
        free = u["role"] == "admin" or (own and bug_on("P02"))
        if u["role"] == "auditor":
            if not bug_on("X01"):
                return no("read_only")
            free = True
        elif not free:
            if own:
                return no("own_request")
            if not (manages or finance):
                return no("forbidden")
        if status not in ("Submitted", "Awaiting finance"):
            return wrong
        if not free and not (manages if status == "Submitted" else finance):
            return no("forbidden")
        return None
    if action in ("edit", "submit"):
        if not own:
            return no("forbidden")
        allowed = ("Draft",) if action == "submit" else ("Draft", "Submitted", "Awaiting finance", "Approved")
        return None if status in allowed else wrong
    if action == "receive":
        if not (own or u["role"] == "admin"):
            return no("forbidden")
        return None if status in ("Approved", "Partially Received") else wrong
    if action == "cancel":
        if not (own or u["role"] == "admin"):
            return no("forbidden")
        allowed = ["Draft", "Submitted", "Awaiting finance", "Approved", "Partially Received", "Received"]
        if bug_on("P08"):
            allowed.append("Paid")
        if status in allowed:
            return None
        return no("paid_no_cancel", 422) if status == "Paid" else wrong
    if u["role"] != "finance":
        return no("forbidden")
    inv = po_invoice_of(db, r["id"])
    if action == "invoice":
        allowed = ["Partially Received", "Received"] + (["Approved"] if bug_on("P05") else [])
        if status not in allowed:
            return no("receipt_first", 422) if status == "Approved" else wrong
        return no("invoice_exists", 422) if inv else None
    if not inv:
        return no("no_invoice", 422)
    if inv["status"] == "Cancelled" or status == "Cancelled":
        return wrong
    return no("already_paid", 422) if inv["status"] == "Paid" and not bug_on("P06") else None

def read_lines(form):
    lines = []
    for i in range(1, 6):
        item = str(form.get(f"item_{i}", "")).strip(" \t\r\n")[:100]
        qty, price = str(form.get(f"qty_{i}", "")).strip(), str(form.get(f"price_{i}", "")).strip()
        if not (item or qty or price):
            continue
        if not item:
            raise bad("required", field=f"Item {i}")
        q = whole(qty, f"Quantity {i}")
        if q == 0:
            raise bad("bad_number", field=f"Quantity {i}")
        lines.append((item, q, amount(price)))
    if not lines:
        raise bad("lines_required")
    return lines

def po_create(db, u, form):
    if u["role"] not in INTERNAL:
        raise Refuse(403, MSG["forbidden"])
    title = text(form, "title", "Title")
    lines = read_lines(form)
    rid = db.insert("purchase_orders", user_id=u["id"], title=title, total_cents=sum(q * p for _, q, p in lines),
                    status="Draft", created_at=STAMP)
    for item, q, p in lines:
        db.insert("po_lines", po_id=rid, item=item, qty=q, price_cents=p)
    audit(db, u, "create", "po", rid, "", "Draft")
    return MSG["po_saved"].format(id=rid), "/po"

def changed(db, u, r, action, total):
    """A change to the lines: update the total and, after any approval, ask for approval again."""
    status = r["status"]
    values = {"total_cents": total}
    if status in ("Awaiting finance", "Approved") and not bug_on("P03"):
        status = "Submitted"
        values.update(status=status, manager_approved_by=None, finance_approved_by=None)
    db.update("purchase_orders", r["id"], **values)
    audit(db, u, action, "po", r["id"], f"{r['status']} total={money(r['total_cents'])}", f"{status} total={money(total)}")
    return status

def po_act(db, u, rid, action, form):
    r = record(db, "purchase_orders", rid)
    require(po_check(db, u, r, action))
    before, after = r["status"], r["status"]
    if action == "edit":
        lines = read_lines(form)
        db.run("DELETE FROM po_lines WHERE po_id=?", rid)
        for item, q, p in lines:
            db.insert("po_lines", po_id=rid, item=item, qty=q, price_cents=p)
        after = changed(db, u, r, "edit", sum(q * p for _, q, p in lines))
        return MSG["po_updated"].format(id=rid, status=after), f"/po/{rid}"
    if action == "submit":
        after = "Submitted"
        db.update("purchase_orders", rid, status=after)
    elif action == "approve":
        if before == "Submitted":
            after = "Awaiting finance" if r["total_cents"] >= 100000 and not bug_on("P01") else "Approved"
            db.update("purchase_orders", rid, status=after, manager_approved_by=u["id"])
        else:
            after = "Approved"
            db.update("purchase_orders", rid, status=after, finance_approved_by=u["id"])
        notify(db, r["user_id"], True, "purchase order", rid)
    elif action == "reject":
        after = "Rejected"
        db.update("purchase_orders", rid, status=after)
        notify(db, r["user_id"], False, "purchase order", rid)
    elif action == "cancel":
        after = "Cancelled"
        db.update("purchase_orders", rid, status=after)
        db.run("UPDATE invoices SET status='Cancelled' WHERE po_id=?", rid)
    elif action == "receive":
        lines = po_lines(db, rid)
        got = []
        for line in lines:
            value = str(form.get(f"received_{line['id']}", "")).strip()
            got.append(whole(value, "Quantity received now") if value else 0)
        if not any(got):
            raise bad("nothing_received")
        for line, n in zip(lines, got):
            if line["received_qty"] + n > line["qty"] and not bug_on("P04"):
                raise bad("over_received")
            db.update("po_lines", line["id"], received_qty=line["received_qty"] + n)
        after = "Received" if all(l["received_qty"] + n >= l["qty"] for l, n in zip(lines, got)) else "Partially Received"
        db.update("purchase_orders", rid, status=after)
    elif action == "invoice":
        cents = amount(form.get("amount", ""))
        received = sum(l["received_qty"] * l["price_cents"] for l in po_lines(db, rid))
        if cents > (received or r["total_cents"]):
            raise bad("invoice_too_high")
        db.insert("invoices", po_id=rid, amount_cents=cents, status="Recorded", created_at=STAMP)
    elif action == "pay":
        inv = po_invoice_of(db, rid)
        db.update("invoices", inv["id"], status="Paid")
        db.insert("payments", kind="po", ref_id=rid, amount_cents=inv["amount_cents"], paid_by=u["id"], created_at=STAMP)
        after = "Paid"
        db.update("purchase_orders", rid, status=after)
    audit(db, u, action, "po", rid, before, after)
    return MSG["po_" + action].format(id=rid, status=after), f"/po/{rid}" if action in ("receive", "invoice") else "/po"

def po_remove_line(db, u, rid, line_id):
    r = record(db, "purchase_orders", rid)
    require(po_check(db, u, r, "edit"))
    lines = po_lines(db, rid)
    if line_id not in [l["id"] for l in lines]:
        raise Refuse(403, MSG["not_found"])
    if len(lines) < 2:
        raise bad("last_line")
    db.run("DELETE FROM po_lines WHERE id=?", line_id)
    total = sum(l["qty"] * l["price_cents"] for l in lines if l["id"] != line_id)
    status = changed(db, u, r, "remove_line", r["total_cents"] if bug_on("P07") else total)
    return MSG["po_updated"].format(id=rid, status=status), f"/po/{rid}"

# ---------- expenses ----------
def expense_check(db, u, r, action):
    status = r["status"]
    if action == "pay":
        if u["role"] != "finance":
            return no("forbidden")
        if status == "Approved" or (status == "Submitted" and bug_on("E02")):
            return None
        return no("already_paid", 422) if status == "Paid" else no("wrong_state", 422, status=status)
    if u["role"] == "auditor":
        if not bug_on("X01"):
            return no("read_only")
    elif u["role"] != "admin":
        if r["user_id"] == u["id"]:
            return no("own_request")
        if requester(db, r)["manager_id"] != u["id"]:
            return no("forbidden")
    return None if status == "Submitted" else no("wrong_state", 422, status=status)

def expense_create(db, u, form):
    if u["role"] not in INTERNAL:
        raise Refuse(403, MSG["forbidden"])
    category = choice(form, "category", "Category", tuple(LIMITS))
    cents = amount(form.get("amount", ""))
    day = date(form, "date").isoformat()
    description = text(form, "description", "Description")
    used = db.one("SELECT COALESCE(SUM(amount_cents),0) AS n FROM expense_claims WHERE user_id=? AND category=? "
                  "AND substr(expense_date,1,7)=? AND status IN ('Submitted','Approved','Paid')", u["id"], category, day[:7])["n"]
    if used + cents > LIMITS[category] and not bug_on("E01"):
        raise bad("limit_exceeded")
    rid = db.insert("expense_claims", user_id=u["id"], category=category, amount_cents=cents, expense_date=day,
                    description=description, status="Submitted", created_at=STAMP)
    audit(db, u, "create", "expense", rid, "", "Submitted")
    return MSG["expense_saved"].format(id=rid), "/expenses"

def reimburse(db, user_id, cents):
    bal = balance_of(db, user_id)
    db.update("balances", bal["id"], reimbursed_cents=bal["reimbursed_cents"] + cents)

def expense_act(db, u, rid, action):
    r = record(db, "expense_claims", rid)
    require(expense_check(db, u, r, action))
    if action == "approve":
        after = "Approved"
        cents = r["amount_cents"] // 100 * 100 if bug_on("E04") else r["amount_cents"]
        db.update("expense_claims", rid, status=after, amount_cents=cents, decided_by=u["id"])
        notify(db, r["user_id"], True, "expense claim", rid)
    elif action == "reject":
        after = "Rejected"
        db.update("expense_claims", rid, status=after, decided_by=u["id"])
        if bug_on("E03"):
            reimburse(db, r["user_id"], r["amount_cents"])
        notify(db, r["user_id"], False, "expense claim", rid)
    else:
        after = "Paid"
        db.update("expense_claims", rid, status=after)
        db.insert("payments", kind="expense", ref_id=rid, amount_cents=r["amount_cents"], paid_by=u["id"], created_at=STAMP)
        if not bug_on("E05"):
            reimburse(db, r["user_id"], r["amount_cents"])
    audit(db, u, action, "expense", rid, r["status"], after)
    return MSG["expense_" + action].format(id=rid), "/expenses"

# ---------- tickets ----------
def ticket_check(u, r, action):
    status = r["status"]
    wrong = no("wrong_state", 422, status=status)
    if action == "assign":
        if u["role"] != "agent":
            return no("forbidden")
        return None if status == "Open" and r["assignee_id"] is None else wrong
    if action in ("escalate", "resolve"):
        if not (u["role"] == "admin" or (u["role"] == "agent" and r["assignee_id"] == u["id"])):
            return no("forbidden")
        if status != "In Progress" or (action == "escalate" and r["escalated"]):
            return wrong
        return None
    if action == "close":
        if u["role"] != "admin":
            return no("forbidden")
        return None if status == "Resolved" else wrong
    if not (u["role"] == "customer" and r["customer_id"] == u["id"]):
        return no("forbidden")
    if status != "Resolved":
        return wrong
    age = datetime.date.fromisoformat(NOW) - datetime.date.fromisoformat(r["resolved_at"])
    return None if age.days <= 7 else no("reopen_expired", 422)

def ticket_create(db, u, form):
    if u["role"] != "customer":
        raise Refuse(403, MSG["forbidden"])
    subject = text(form, "subject", "Subject")
    description = text(form, "description", "Description")
    priority = choice(form, "priority", "Priority", ("Low", "Normal", "High"))
    rid = db.insert("tickets", customer_id=u["id"], subject=subject, description=description, priority=priority,
                    status="Open", created_at=STAMP)
    audit(db, u, "create", "ticket", rid, "", "Open")
    return MSG["ticket_saved"].format(id=rid), "/tickets"

def ticket_act(db, u, rid, action, form):
    r = record(db, "tickets", rid)
    require(ticket_check(u, r, action))
    before, after = r["status"], r["status"]
    if action == "assign":
        after = "In Progress"
        db.update("tickets", rid, status=after, assignee_id=u["id"])
    elif action == "escalate":
        before, after = "priority=" + r["priority"], "priority=" + (r["priority"] if bug_on("T03") else "High")
        db.update("tickets", rid, escalated=1)
        if not bug_on("T03"):
            admin = db.one("SELECT id FROM users WHERE role='admin' ORDER BY id")["id"]
            db.update("tickets", rid, priority="High", assignee_id=admin)
    elif action == "resolve":
        note = str(form.get("note", "")).replace("\r\n", "\n").strip(" \t\r\n")[:500]
        if not note and not bug_on("T05"):
            raise bad("note_required")
        after = "Resolved"
        db.update("tickets", rid, status=after, resolved_at=NOW)
        if note:
            db.insert("ticket_notes", ticket_id=rid, user_id=u["id"], kind="resolution", body=note, created_at=STAMP)
    elif action == "reopen":
        if bug_on("T01"):
            return MSG["ticket_reopen"].format(id=rid), f"/tickets/{rid}"
        after = "Open"
        db.update("tickets", rid, status=after, assignee_id=None, resolved_at=None, escalated=0)
    elif action == "close":
        after = "Closed"
        db.update("tickets", rid, status=after)
    audit(db, u, action, "ticket", rid, before, after)
    return MSG["ticket_" + action].format(id=rid), "/tickets"

# ---------- employees ----------
def approver_ids_ok(person):
    return person and person["role"] in ("manager", "admin") and (person["active"] or bug_on("B03"))

def deactivate_check(u, target):
    if u["role"] not in ("hr", "admin"):
        return no("forbidden")
    if target["role"] not in INTERNAL or target["role"] == "admin" or target["id"] == u["id"]:
        return no("forbidden")
    return None if target["active"] else no("wrong_state", 422, status="Inactive")

def employee_create(db, u, form):
    if u["role"] not in ("hr", "admin"):
        raise Refuse(403, MSG["forbidden"])
    name = text(form, "name", "Name")
    email = text(form, "email", "Email")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise bad("bad_email")
    manager_id = str(form.get("manager_id", ""))
    manager = db.get("users", int(manager_id)) if re.fullmatch(r"[0-9]{1,9}", manager_id) else None
    if not approver_ids_ok(manager):
        raise bad("bad_manager")
    role = choice(form, "role", "Role", ("employee", "manager"))
    if not bug_on("B04") and db.one("SELECT 1 AS x FROM users WHERE lower(email)=lower(?)", email):
        raise bad("duplicate_email")
    password = json.loads((SPEC / "seed.json").read_text())["password"]
    rid = db.insert("users", name=name, email=email, password=password, role=role,
                    manager_id=None if bug_on("B02") else manager["id"], active=1)
    db.insert("balances", user_id=rid, annual=0 if bug_on("B01") else 20, sick=0 if bug_on("B01") else 10)
    audit(db, u, "create", "user", rid, "", "Active")
    return MSG["employee_created"].format(id=rid), "/employees"

def employee_deactivate(db, u, rid):
    target = record(db, "users", rid)
    require(deactivate_check(u, target))
    db.update("users", rid, active=0)
    if not bug_on("B03"):
        db.run("DELETE FROM sessions WHERE user_id=?", rid)
    audit(db, u, "deactivate", "user", rid, "Active", "Inactive")
    return MSG["employee_deactivated"].format(id=rid), "/employees"

def employee_balance(db, u, rid, form):
    if u["role"] not in ("hr", "admin"):
        raise Refuse(403, MSG["forbidden"])
    record(db, "users", rid)
    bal = balance_of(db, rid)
    if not bal:
        raise Refuse(403, MSG["not_found"])
    kind = choice(form, "type", "Type", ("Annual", "Sick"))
    days = whole(form.get("days", ""), "Days")
    if days > 365:
        raise bad("bad_number", field="Days")
    column = kind.lower()
    db.update("balances", bal["id"], **{column: days})
    audit(db, u, "adjust_balance", "user", rid, f"{column}={bal[column]}", f"{column}={days}")
    return MSG["balance_updated"].format(id=rid), f"/employees/{rid}"

# ---------- dispatch ----------
def record(db, table, rid):
    row = db.get(table, rid)
    if not row:
        raise Refuse(403, MSG["not_found"])
    return row

ID = r"([0-9]{1,9})"
ROUTES = [
    (r"/employees", lambda db, u, f: employee_create(db, u, f)),
    (rf"/employees/{ID}/deactivate", lambda db, u, f, i: employee_deactivate(db, u, int(i))),
    (rf"/employees/{ID}/balance", lambda db, u, f, i: employee_balance(db, u, int(i), f)),
    (r"/leave", lambda db, u, f: leave_create(db, u, f)),
    (rf"/leave/{ID}/(approve|reject|cancel)", lambda db, u, f, i, a: leave_act(db, u, int(i), a)),
    (r"/po", lambda db, u, f: po_create(db, u, f)),
    (rf"/po/{ID}/(submit|approve|reject|cancel|edit|receive|invoice|pay)", lambda db, u, f, i, a: po_act(db, u, int(i), a, f)),
    (rf"/po/{ID}/lines/{ID}/remove", lambda db, u, f, i, l: po_remove_line(db, u, int(i), int(l))),
    (r"/expenses", lambda db, u, f: expense_create(db, u, f)),
    (rf"/expenses/{ID}/(approve|reject|pay)", lambda db, u, f, i, a: expense_act(db, u, int(i), a)),
    (r"/tickets", lambda db, u, f: ticket_create(db, u, f)),
    (rf"/tickets/{ID}/(assign|escalate|resolve|reopen|close)", lambda db, u, f, i, a: ticket_act(db, u, int(i), a, f)),
]

def perform(db, u, path, form):
    """Returns (status, message, redirect). status 303 = done; 403/422 = refused; 404 = no such action."""
    for pattern, handler in ROUTES:
        m = re.fullmatch(pattern, path)
        if not m:
            continue
        if not u:
            return 403, MSG["login_required"], "/login"
        x01 = bug_on("X01") and re.fullmatch(r"/(leave|po|expenses)/[0-9]+/(approve|reject)", path)
        if u["role"] == "auditor" and not x01:
            return 403, MSG["read_only"], None
        db.run("BEGIN IMMEDIATE")
        try:
            db.run("DELETE FROM meta WHERE key='stale_leave'")
            message, target = handler(db, u, form, *m.groups())
            db.run("COMMIT")
            return 303, message, target
        except Refuse as e:
            db.run("ROLLBACK")
            return e.status, e.message, None
        except Exception:
            db.run("ROLLBACK")
            raise
    return 404, MSG["not_found"], None
