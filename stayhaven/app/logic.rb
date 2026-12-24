# Stayhaven business rules. Every planted bug is a single Bugs.on("XX") check in this file.
require "json"
require "date"
require_relative "bugs"
require_relative "db"

module Logic
  WEEKEND_SURCHARGE_PCT = 20
  LONG_STAY_NIGHTS = 7
  LONG_STAY_PCT = 10
  DEPOSIT_PCT = 20
  MAX_NIGHTS = 14
  MAX_REDEEM_PCT = 50
  CHARGE_KINDS = ["Minibar", "Room service", "Parking", "Laundry"].freeze
  TYPES = %w[Standard Deluxe Suite].freeze

  class Refused < StandardError
    attr_reader :code
    def initialize(code, msg)
      super(msg)
      @code = code
    end
  end

  module_function

  def on(id) = Bugs.on(id)
  def today = DB.today

  def refuse(code, msg) = raise(Refused.new(code, msg))

  def money(cents)
    c = cents.to_i
    format("%s%d.%02d", c.negative? ? "-" : "", c.abs / 100, c.abs % 100)
  end

  def parse_money(s)
    s = s.to_s.strip
    return nil unless s.match?(/\A\d+(\.\d{1,2})?\z/)
    whole, frac = s.split(".")
    whole.to_i * 100 + (frac || "0").ljust(2, "0").to_i
  end

  def date(s)
    Date.iso8601(s.to_s.strip)
  rescue ArgumentError
    nil
  end

  def audit(c, actor, action, entity, id, before = nil, after = nil)
    c.execute("INSERT INTO audit (actor_id,action,entity,entity_id,before,after,created_on) VALUES (?,?,?,?,?,?,?)",
              [actor["id"], action, entity, id, before&.to_json, after&.to_json, today.iso8601])
  end

  def notify(c, uid, msg)
    c.execute("INSERT INTO notifications (user_id,message,created_on) VALUES (?,?,?)", [uid, msg, today.iso8601])
  end

  def staff?(u) = %w[admin frontdesk].include?(u["role"])

  def get_res(c, id)
    r = c.get_first_row("SELECT r.*, u.name AS guest_name, u.points AS guest_points, m.number AS room_number, m.type AS room_type," \
                        " m.status AS room_status, m.rate_cents FROM reservations r JOIN users u ON u.id=r.guest_id" \
                        " JOIN rooms m ON m.id=r.room_id WHERE r.id=?", [id])
    refuse(404, "Reservation not found") unless r
    r
  end

  def can_view?(u, r)
    return true if staff?(u)
    return false unless u["role"] == "guest"
    r["guest_id"] == u["id"] || on("PV01")
  end

  # ------------------------------------------------------------ pricing
  def nightly_rate(rate, night)
    [5, 6].include?(night.wday) ? rate * (100 + WEEKEND_SURCHARGE_PCT) / 100 : rate
  end

  def night_dates(ci, co)
    nights = (ci...co).to_a
    nights = nights.map { |d| d + 1 } if on("PR01")
    nights
  end

  def quote(rate, ci, co, redeem = 0)
    nights = night_dates(ci, co).map { |d| {date: d, rate: nightly_rate(rate, d)} }
    room_total = nights.sum { |n| n[:rate] }
    long = nights.size >= LONG_STAY_NIGHTS
    long = nights.size > LONG_STAY_NIGHTS if on("PR02")
    long_cents = long ? room_total * LONG_STAY_PCT / 100 : 0
    total = room_total - long_cents - redeem
    {nights: nights, room_total: room_total, long_stay: long_cents, points: redeem, total: total,
     deposit: total * DEPOSIT_PCT / 100}
  end

  # ------------------------------------------------------------ availability
  def overlaps?(r, ci, co)
    a = Date.iso8601(r["check_in"])
    b = Date.iso8601(r["check_out"])
    return ci >= a && ci < b if on("AV02")
    return ci <= b && a <= co if on("AV01")
    ci < b && a < co
  end

  def room_free?(c, room_id, ci, co, exclude = 0)
    c.execute("SELECT * FROM reservations WHERE room_id=? AND id!=? AND status IN ('Confirmed','Checked in')", [room_id, exclude])
     .none? { |r| overlaps?(r, ci, co) }
  end

  def free_rooms(c, type, ci, co)
    c.execute("SELECT * FROM rooms WHERE type=? ORDER BY number", [type]).select { |m| room_free?(c, m["id"], ci, co) }
  end

  def check_dates(ci_s, co_s)
    ci = date(ci_s)
    co = date(co_s)
    refuse(422, "Check-in and check-out must be valid dates") unless ci && co
    refuse(422, "Check-in cannot be in the past") if ci < today
    refuse(422, "Check-out must be after check-in") unless co > ci
    refuse(422, "A stay can be at most #{MAX_NIGHTS} nights") if (co - ci).to_i > MAX_NIGHTS
    [ci, co]
  end

  # ------------------------------------------------------------ booking
  def book(c, u, f)
    if u["role"] == "guest"
      guest = u
    elsif staff?(u)
      guest = c.get_first_row("SELECT * FROM users WHERE id=? AND role='guest'", [f["guest_id"].to_i])
      refuse(422, "Choose a guest") unless guest
    else
      refuse(403, "Only guests and the front desk can make reservations")
    end
    type = f["room_type"].to_s
    refuse(422, "Choose a room type") unless TYPES.include?(type)
    ci, co = check_dates(f["check_in"], f["check_out"])
    sample = c.get_first_row("SELECT * FROM rooms WHERE type=? ORDER BY number LIMIT 1", [type])
    guests = Integer(f["guests"].to_s.strip, exception: false) || 0
    refuse(422, "Guests must be at least 1") if guests < 1
    refuse(422, "A #{type} room sleeps at most #{sample['capacity']} guests") if guests > sample["capacity"] && !on("CP01")
    redeem = Integer(f["redeem_points"].to_s.strip.then { |s| s.empty? ? "0" : s }, exception: false)
    refuse(422, "Points to redeem must be a whole number in steps of 100") if redeem.nil? || redeem.negative? || redeem % 100 != 0
    points = c.get_first_value("SELECT points FROM users WHERE id=?", [guest["id"]])
    refuse(422, "You only have #{points} points") if redeem > points && !on("LY02")
    base = quote(sample["rate_cents"], ci, co)
    max_redeem = (base[:room_total] - base[:long_stay]) * MAX_REDEEM_PCT / 100
    refuse(422, "Points can cover at most #{MAX_REDEEM_PCT}% of the stay (#{money(max_redeem)})") if redeem > max_redeem
    room = free_rooms(c, type, ci, co).first
    refuse(422, "No #{type} room is free for those dates") unless room
    q = quote(room["rate_cents"], ci, co, redeem)
    c.execute("INSERT INTO reservations (guest_id,room_id,check_in,check_out,guests,nights,room_total_cents,long_stay_cents," \
              "points_redeemed,total_cents,deposit_cents,status,created_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,'Confirmed',?)",
              [guest["id"], room["id"], ci.iso8601, co.iso8601, guests, (co - ci).to_i, q[:room_total], q[:long_stay],
               redeem, q[:total], q[:deposit], today.iso8601])
    id = c.last_insert_row_id
    c.execute("UPDATE users SET points=points-? WHERE id=?", [redeem, guest["id"]]) if redeem.positive?
    audit(c, u, "book", "reservation", id, nil, {status: "Confirmed", room: room["number"], total: money(q[:total])})
    notify(c, guest["id"], "Reservation ##{id} confirmed: #{type} room #{room['number']}, #{ci} to #{co}, total #{money(q[:total])}," \
                           " deposit #{money(q[:deposit])} paid")
    [id, "Reservation confirmed: room #{room['number']}, total #{money(q[:total])}, deposit #{money(q[:deposit])} paid"]
  end

  def refund_for(r)
    days = (Date.iso8601(r["check_in"]) - today).to_i
    full = on("CX01") ? days > 7 : days >= 7
    return r["deposit_cents"] if full
    return r["deposit_cents"] / 2 if days >= 3
    0
  end

  def cancel(c, u, id)
    r = get_res(c, id)
    own = u["role"] == "guest" && r["guest_id"] == u["id"]
    refuse(403, "You can only cancel your own reservations") unless own || staff?(u)
    allowed = r["status"] == "Confirmed" || (on("CX02") && r["status"] == "Checked in")
    refuse(422, "Only Confirmed reservations can be cancelled (this one is #{r['status']})") unless allowed
    refund = refund_for(r)
    c.execute("UPDATE reservations SET status='Cancelled', refund_cents=? WHERE id=?", [refund, id])
    c.execute("UPDATE users SET points=points+? WHERE id=?", [r["points_redeemed"], r["guest_id"]]) if r["points_redeemed"].positive?
    audit(c, u, "cancel", "reservation", id, {status: r["status"]}, {status: "Cancelled", refund: money(refund)})
    notify(c, r["guest_id"], "Reservation ##{id} cancelled. Deposit refund: #{money(refund)}")
    "Reservation cancelled. Deposit refund: #{money(refund)} of #{money(r['deposit_cents'])}"
  end

  def check_in(c, u, id)
    refuse(403, "Only the front desk can check guests in") unless staff?(u)
    r = get_res(c, id)
    refuse(422, "Only Confirmed reservations can be checked in (this one is #{r['status']})") unless r["status"] == "Confirmed"
    refuse(422, "Check-in is only possible on the arrival date (#{r['check_in']})") unless Date.iso8601(r["check_in"]) == today
    if r["room_status"] != "Clean" && !on("CI01")
      refuse(422, "Room #{r['room_number']} is #{r['room_status']}. Housekeeping must clean it first")
    end
    c.execute("UPDATE reservations SET status='Checked in' WHERE id=?", [id])
    audit(c, u, "check in", "reservation", id, {status: "Confirmed"}, {status: "Checked in"})
    "#{r['guest_name']} checked in to room #{r['room_number']}"
  end

  def add_charge(c, u, id, kind, amount)
    refuse(403, "Only the front desk can add charges") unless staff?(u)
    r = get_res(c, id)
    refuse(422, "Charges can only be added during a stay (this reservation is #{r['status']})") unless r["status"] == "Checked in"
    refuse(422, "Choose a charge type") unless CHARGE_KINDS.include?(kind)
    cents = parse_money(amount)
    refuse(422, "Amount must be a positive number with up to 2 decimals") unless cents&.positive?
    c.execute("INSERT INTO charges (reservation_id,kind,amount_cents,added_by,added_on) VALUES (?,?,?,?,?)", [id, kind, cents, u["id"], today.iso8601])
    audit(c, u, "add charge", "reservation", id, nil, {kind: kind, amount: money(cents)})
    "#{kind} #{money(cents)} added to room #{r['room_number']}"
  end

  def extras(c, id)
    c.get_first_value("SELECT COALESCE(SUM(amount_cents),0) FROM charges WHERE reservation_id=?", [id])
  end

  def balance(c, r)
    due = r["total_cents"] + extras(c, r["id"])
    due -= r["deposit_cents"] unless on("CO01")
    due
  end

  def check_out(c, u, id)
    refuse(403, "Only the front desk can check guests out") unless staff?(u)
    r = get_res(c, id)
    refuse(422, "Only Checked in reservations can be checked out (this one is #{r['status']})") unless r["status"] == "Checked in"
    bal = balance(c, r)
    earned_on = r["total_cents"]
    earned_on += extras(c, id) if on("LY01")
    points = earned_on / 100
    c.execute("UPDATE reservations SET status='Checked out', balance_paid_cents=?, points_earned=? WHERE id=?", [bal, points, id])
    c.execute("UPDATE users SET points=points+? WHERE id=?", [points, r["guest_id"]])
    c.execute("UPDATE rooms SET status='Dirty' WHERE id=?", [r["room_id"]]) unless on("HK01")
    audit(c, u, "check out", "reservation", id, {status: "Checked in"}, {status: "Checked out", balance: money(bal), points: points})
    notify(c, r["guest_id"], "Thank you for staying with us. Balance settled: #{money(bal)}. You earned #{points} points")
    "#{r['guest_name']} checked out. Balance settled: #{money(bal)}. Points earned: #{points}"
  end

  def mark_clean(c, u, room_id)
    refuse(403, "Only housekeeping can mark rooms clean") unless %w[housekeeping admin].include?(u["role"])
    m = c.get_first_row("SELECT * FROM rooms WHERE id=?", [room_id])
    refuse(404, "Room not found") unless m
    refuse(422, "Room #{m['number']} is already Clean") if m["status"] == "Clean"
    c.execute("UPDATE rooms SET status='Clean' WHERE id=?", [room_id])
    audit(c, u, "mark clean", "room", room_id, {status: m["status"]}, {status: "Clean"})
    "Room #{m['number']} marked Clean"
  end
end
