# Regenerates spec/seed.json (only needed when the seed changes).
import json, pathlib
PW = "Flowbed!2026"
T = "2026-01-05T09:00:00Z"
def user(i, name, email, role, mgr): return dict(id=i, name=name, email=email+"@flowbed.test", password=PW, role=role, manager_id=mgr, active=1)
users = [user(1,"Ada","ada","admin",None), user(2,"Hana","hana","hr",1), user(3,"Max","max","manager",1),
  user(4,"Mia","mia","manager",1), user(5,"Eli","eli","employee",3), user(6,"Eva","eva","employee",3),
  user(7,"Ed","ed","employee",4), user(8,"Fay","fay","finance",1), user(9,"Alan","alan","agent",1),
  user(10,"Cora","cora","customer",None), user(11,"Cal","cal","customer",None), user(12,"Aud","aud","auditor",None)]
bal = {i:[20,10,0] for i in range(1,10)}
bal[5] = [20,8,2500]; bal[6] = [15,10,0]
balances = [dict(id=i, user_id=i, annual=v[0], sick=v[1], reimbursed_cents=v[2]) for i,v in bal.items()]
def leave(i,u,t,s,e,d,reason,status,ded=0,by=None): return dict(id=i,user_id=u,type=t,start_date=s,end_date=e,days=d,deducted_days=ded,reason=reason,status=status,decided_by=by,created_at=T)
leaves = [leave(1,5,"Annual","2026-02-02","2026-02-04",3,"Family visit","Requested"),
  leave(2,6,"Annual","2026-02-02","2026-02-04",3,"Family visit","Requested"),
  leave(3,7,"Annual","2026-02-02","2026-02-04",3,"Family visit","Requested"),
  leave(4,5,"Sick","2026-01-05","2026-01-06",2,"Flu","Approved",2,3),
  leave(5,6,"Annual","2026-03-09","2026-03-13",5,"Holiday","Approved",5,3),
  leave(6,3,"Annual","2026-04-06","2026-04-07",2,"Family visit","Requested"),
  leave(7,7,"Unpaid","2026-03-02","2026-03-03",2,"Moving house","Requested"),
  leave(8,4,"Annual","2026-04-06","2026-04-07",2,"Family visit","Requested")]
pos, lines = [], []
def po(i,u,title,qty,price,status,mgr=None,fin=None,received=0):
    pos.append(dict(id=i,user_id=u,title=title,total_cents=qty*price*100,status=status,manager_approved_by=mgr,finance_approved_by=fin,created_at=T))
    lines.append(dict(id=len(lines)+1,po_id=i,item=title,qty=qty,price_cents=price*100,received_qty=received))
po(1,5,"Office chairs",4,150,"Submitted"); po(2,6,"Office chairs",10,150,"Submitted"); po(3,7,"Office chairs",4,150,"Submitted")
po(4,5,"Laptops",2,900,"Awaiting finance",3); po(5,6,"Monitors",3,200,"Approved",3); po(6,7,"Monitors",6,200,"Approved",4,8)
po(7,3,"Team desks",5,300,"Submitted"); po(8,6,"Headsets",10,50,"Received",3,None,10); po(9,7,"Keyboards",5,40,"Paid",4,None,5)
invoices = [dict(id=1,po_id=8,amount_cents=50000,status="Recorded",created_at=T), dict(id=2,po_id=9,amount_cents=20000,status="Paid",created_at=T)]
def claim(i,u,cat,cents,date,desc,status,by=None): return dict(id=i,user_id=u,category=cat,amount_cents=cents,expense_date=date,description=desc,status=status,decided_by=by,created_at=T)
claims = [claim(1,5,"Travel",12050,"2026-01-08","Taxi to client","Submitted"), claim(2,6,"Travel",12050,"2026-01-08","Taxi to client","Submitted"),
  claim(3,7,"Travel",12050,"2026-01-08","Taxi to client","Submitted"), claim(4,5,"Meals",4275,"2026-01-09","Team lunch","Approved",3),
  claim(5,6,"Meals",4275,"2026-01-09","Team lunch","Approved",3), claim(6,7,"Other",3000,"2026-01-09","Desk lamp","Rejected",4),
  claim(7,5,"Other",2500,"2026-01-06","Desk lamp","Paid",3), claim(8,3,"Travel",8000,"2026-01-08","Taxi to client","Submitted")]
payments = [dict(id=1,kind="po",ref_id=9,amount_cents=20000,paid_by=8,created_at=T), dict(id=2,kind="expense",ref_id=7,amount_cents=2500,paid_by=8,created_at=T)]
def ticket(i,c,a,subj,pri,status,resolved=None): return dict(id=i,customer_id=c,assignee_id=a,subject=subj,description=subj+". Please help.",priority=pri,escalated=0,status=status,resolved_at=resolved,created_at=T)
tickets = [ticket(1,10,None,"Cannot log in to portal","High","Open"), ticket(2,11,None,"Cannot log in to portal","Normal","Open"),
  ticket(3,10,9,"Invoice is wrong","Normal","In Progress"), ticket(4,11,9,"Invoice is wrong","Normal","Resolved","2026-01-12"),
  ticket(5,10,9,"Delivery is late","Low","Resolved","2026-01-05"), ticket(6,11,9,"Delivery is late","Low","Closed","2026-01-05"),
  ticket(7,10,9,"Delivery is late","Normal","Resolved","2026-01-12")]
notes = [dict(id=n+1,ticket_id=t,user_id=9,kind="resolution",body="Fixed and confirmed.",created_at=T) for n,t in enumerate([4,5,6,7])]
seed = dict(password=PW, tables=dict(users=users,balances=balances,leave_requests=leaves,purchase_orders=pos,po_lines=lines,
  invoices=invoices,payments=payments,expense_claims=claims,tickets=tickets,ticket_notes=notes))
pathlib.Path(__file__).with_name("seed.json").write_text(json.dumps(seed, indent=1)+"\n")
