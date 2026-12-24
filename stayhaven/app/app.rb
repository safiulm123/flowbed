# Stayhaven: a small hotel app used as a QA test bed. Bugs are switched in bugs.rb only.
require "sinatra/base"
require "json"
require_relative "db"
require_relative "bugs"
require_relative "logic"

class Stayhaven < Sinatra::Base
  TRUTH_TOKEN = ENV.fetch("STAYHAVEN_TRUTH_TOKEN", "stayhaven-truth")

  set :root, __dir__
  set :views, File.join(__dir__, "views")
  set :public_folder, File.join(__dir__, "public")
  set :erb, escape_html: true
  set :host_authorization, {permitted_hosts: []}
  set :show_exceptions, false
  set :raise_errors, false
  set :dump_errors, true
  use Rack::Session::Cookie, key: "stayhaven_session", path: "/", same_site: :lax, httponly: true,
                             secret: ENV.fetch("STAYHAVEN_SECRET", "stayhaven-dev-secret-" + "x" * 64)

  helpers do
    def db
      @db ||= DB.connect
    end

    def me
      return @me if defined?(@me)
      @me = session[:uid] && db.get_first_row("SELECT id, username, name, role, points FROM users WHERE id=?", [session[:uid]])
    end

    def money(c) = Logic.money(c)
    def staff? = me && Logic.staff?(me)

    def flash(msg)
      (session[:flash] ||= []) << msg
    end

    def take_flash
      session.delete(:flash) || []
    end

    def page(name, title, locals = {})
      @title = title
      erb name, locals: locals
    end

    def login_required!
      return if me
      redirect(request.get? ? "/login?next=#{Rack::Utils.escape(request.fullpath)}" : "/login", 303)
    end

    # Run one state-changing rule in a transaction. A refused action rolls back and changes nothing.
    def act
      msg = nil
      db.transaction { msg = yield(db) }
      flash(msg) if msg.is_a?(String)
      msg
    end

    def back(default)
      n = params["next"].to_s
      redirect((n.start_with?("/") && !n.start_with?("//")) ? n : default, 303)
    end
  end

  after { @db&.close }

  error Logic::Refused do
    e = env["sinatra.error"]
    status e.code
    page :error, {403 => "Not allowed", 404 => "Not found", 422 => "Action refused"}[e.code], message: e.message
  end

  not_found do
    page :error, "Not found", message: "There is no page at this address"
  end

  # ------------------------------------------------------------ auth
  get "/login" do
    page :login, "Sign in", error: nil
  end

  post "/login" do
    u = db.get_first_row("SELECT * FROM users WHERE username=?", [params["username"].to_s.strip.downcase])
    unless u && DB.check_password(u["password"], params["password"])
      status 401
      return page(:login, "Sign in", error: "Wrong username or password")
    end
    session.clear
    session[:uid] = u["id"]
    nxt = params["next"].to_s
    redirect((nxt.start_with?("/") && !nxt.start_with?("//")) ? nxt : "/", 303)
  end

  post "/logout" do
    session.clear
    redirect "/login", 303
  end

  RES_COLS = "r.*, u.name AS guest_name, m.number AS room_number, m.type AS room_type FROM reservations r" \
             " JOIN users u ON u.id=r.guest_id JOIN rooms m ON m.id=r.room_id"

  # ------------------------------------------------------------ pages
  get "/" do
    login_required!
    t = DB.today.iso8601
    data = {}
    case me["role"]
    when "guest"
      data[:mine] = db.execute("SELECT #{RES_COLS} WHERE r.guest_id=? AND r.status IN ('Confirmed','Checked in') ORDER BY r.check_in", [me["id"]])
    when "housekeeping"
      data[:dirty] = db.execute("SELECT * FROM rooms WHERE status='Dirty' ORDER BY number")
    else
      data[:arrivals] = db.execute("SELECT #{RES_COLS} WHERE r.check_in=? AND r.status='Confirmed' ORDER BY m.number", [t])
      data[:inhouse] = db.execute("SELECT #{RES_COLS} WHERE r.status='Checked in' ORDER BY m.number")
      data[:occupied] = data[:inhouse].size
      data[:rooms] = db.get_first_value("SELECT COUNT(*) FROM rooms")
    end
    page :dashboard, "Dashboard", **data
  end

  get "/rooms" do
    login_required!
    page :rooms, "Rooms", rooms: db.execute("SELECT * FROM rooms ORDER BY number")
  end

  post "/rooms/:id/clean" do
    login_required!
    act { |c| Logic.mark_clean(c, me, params["id"].to_i) }
    back "/rooms"
  end

  get "/availability" do
    login_required!
    ci = Logic.date(params["check_in"])
    co = Logic.date(params["check_out"])
    rows = nil
    error = nil
    if params["check_in"]
      begin
        ci, co = Logic.check_dates(params["check_in"], params["check_out"])
        rows = Logic::TYPES.map do |type|
          sample = db.get_first_row("SELECT * FROM rooms WHERE type=? ORDER BY number LIMIT 1", [type])
          {type: type, capacity: sample["capacity"], free: Logic.free_rooms(db, type, ci, co).size,
           quote: Logic.quote(sample["rate_cents"], ci, co)}
        end
      rescue Logic::Refused => e
        error = e.message
      end
    end
    page :availability, "Availability", rows: rows, error: error, ci: params["check_in"], co: params["check_out"]
  end

  get "/reservations" do
    login_required!
    rows = if me["role"] == "guest"
      db.execute("SELECT #{RES_COLS} WHERE r.guest_id=? ORDER BY r.check_in DESC", [me["id"]])
    elsif staff?
      db.execute("SELECT #{RES_COLS} ORDER BY r.check_in DESC")
    else
      raise Logic::Refused.new(403, "Housekeeping works from the Rooms page")
    end
    page :reservations, "Reservations", rows: rows
  end

  get "/reservations/new" do
    login_required!
    raise Logic::Refused.new(403, "Only guests and the front desk can make reservations") unless me["role"] == "guest" || staff?
    page :reservation_new, "New reservation", guests: db.execute("SELECT * FROM users WHERE role='guest' ORDER BY name"),
                                              rooms: db.execute("SELECT type, MIN(capacity) AS capacity, MIN(rate_cents) AS rate_cents FROM rooms GROUP BY type ORDER BY MIN(rate_cents)")
  end

  post "/reservations/new" do
    login_required!
    id = nil
    act do |c|
      id, msg = Logic.book(c, me, params)
      msg
    end
    redirect "/reservations/#{id}", 303
  end

  get "/reservations/:id" do
    login_required!
    r = Logic.get_res(db, params["id"].to_i)
    raise Logic::Refused.new(403, "You can only view your own reservations") unless Logic.can_view?(me, r)
    ci = Date.iso8601(r["check_in"])
    co = Date.iso8601(r["check_out"])
    q = Logic.quote(r["rate_cents"], ci, co, r["points_redeemed"])
    own = me["role"] == "guest" && r["guest_id"] == me["id"]
    page :reservation, "Reservation ##{r['id']}", r: r, q: q,
         charges: db.execute("SELECT ch.*, u.name FROM charges ch JOIN users u ON u.id=ch.added_by WHERE reservation_id=? ORDER BY ch.id", [r["id"]]),
         extras: Logic.extras(db, r["id"]), balance: Logic.balance(db, r),
         can_cancel: r["status"] == "Confirmed" && (own || staff?),
         refund_preview: r["status"] == "Confirmed" ? Logic.refund_for(r) : nil,
         can_checkin: staff? && r["status"] == "Confirmed" && ci == DB.today && r["room_status"] == "Clean",
         dirty_arrival: staff? && r["status"] == "Confirmed" && ci == DB.today && r["room_status"] != "Clean",
         in_house: staff? && r["status"] == "Checked in", kinds: Logic::CHARGE_KINDS
  end

  post "/reservations/:id/cancel" do
    login_required!
    act { |c| Logic.cancel(c, me, params["id"].to_i) }
    back "/reservations/#{params['id'].to_i}"
  end

  post "/reservations/:id/checkin" do
    login_required!
    act { |c| Logic.check_in(c, me, params["id"].to_i) }
    back "/reservations/#{params['id'].to_i}"
  end

  post "/reservations/:id/charges" do
    login_required!
    act { |c| Logic.add_charge(c, me, params["id"].to_i, params["kind"].to_s, params["amount"]) }
    back "/reservations/#{params['id'].to_i}"
  end

  post "/reservations/:id/checkout" do
    login_required!
    act { |c| Logic.check_out(c, me, params["id"].to_i) }
    back "/reservations/#{params['id'].to_i}"
  end

  get "/notifications" do
    login_required!
    page :notifications, "Notifications", rows: db.execute("SELECT * FROM notifications WHERE user_id=? ORDER BY id DESC", [me["id"]])
  end

  get "/audit" do
    login_required!
    raise Logic::Refused.new(403, "Only an admin can read the audit log") unless me["role"] == "admin"
    page :audit, "Audit log", rows: db.execute("SELECT a.*, u.name FROM audit a JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC")
  end

  # ------------------------------------------------------------ test-bed endpoints (not linked)
  post "/__reset" do
    @db&.close
    @db = nil
    DB.reset
    session.clear
    content_type :json
    {ok: true, now: DB.today.iso8601}.to_json
  end

  def truth_token!
    halt 404, "Not found" unless params["token"] == TRUTH_TOKEN
  end

  get "/__truth/state" do
    truth_token!
    out = {}
    db.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").each do |t|
      out[t["name"]] = db.execute("SELECT * FROM #{t['name']} ORDER BY id").map { |r| r.reject { |k, _| k == "password" } }
    end
    content_type :json
    out.to_json
  end

  get "/__truth/bugs" do
    truth_token!
    content_type :json
    {active: Bugs.active}.to_json
  end
end

if $PROGRAM_NAME == __FILE__
  DB.reset unless File.exist?(DB.path)
  port = (ENV["PORT"] || 4401).to_i
  puts "Stayhaven on http://localhost:#{port}  bugs: #{Bugs.active.join(',').then { |s| s.empty? ? 'none' : s }}" \
       "  clock: #{DB.today}  truth token: #{Stayhaven::TRUTH_TOKEN}"
  Stayhaven.run!(bind: "127.0.0.1", port: port, server: "webrick", quiet: true)
end
