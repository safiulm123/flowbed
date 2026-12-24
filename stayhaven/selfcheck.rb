# Self-check: for every bug, run its trigger in clean mode (rule holds), with only that bug on (symptom shows) and with
# every OTHER bug on (rule still holds). Then crawl every page as every role with all bugs on (no 5xx).
# Uses a throwaway database. Run: bundle exec ruby selfcheck.rb
require "tmpdir"
require "json"
require "rack/mock"

ENV["STAYHAVEN_DB"] = File.join(Dir.mktmpdir, "selfcheck.db")
ENV.delete("STAYHAVEN_NOW")
ENV["APP_ENV"] = "test"
require_relative "app/app"

APP = Stayhaven.new

class Client
  def initialize(user)
    @cookie = nil
    r = post("/login", "username" => user, "password" => DB::PASSWORD)
    raise "login failed for #{user}" unless r.status == 303
  end

  def request(method, path, params = {})
    env = Rack::MockRequest.env_for(path, method: method, params: params)
    env["HTTP_COOKIE"] = @cookie if @cookie
    status, headers, body = APP.call(env)
    text = +""
    body.each { |s| text << s }
    body.close if body.respond_to?(:close)
    sc = headers["set-cookie"]
    sc = sc.join("\n") if sc.is_a?(Array)
    @cookie = sc.split("\n").map { |l| l.split(";").first }.join("; ") if sc && !sc.empty?
    Struct.new(:status, :body).new(status, text)
  end

  def post(path, params = {}) = request("POST", path, params)
  def get(path) = request("GET", path)
end

def login(user) = Client.new(user)

def truth
  status, _h, body = APP.call(Rack::MockRequest.env_for("/__truth/state?token=#{Stayhaven::TRUTH_TOKEN}"))
  raise "truth failed" unless status == 200
  text = +""
  body.each { |s| text << s }
  JSON.parse(text)
end

def find(table, **kw) = truth[table].find { |r| kw.all? { |k, v| r[k.to_s] == v } }
def count(table, **kw) = truth[table].count { |r| kw.all? { |k, v| r[k.to_s] == v } }

def book(user, type, ci, co, guests: 1, redeem: 0)
  login(user).post("/reservations/new", "room_type" => type, "check_in" => ci, "check_out" => co,
                                         "guests" => guests.to_s, "redeem_points" => redeem.to_s).status
end

def plain(html) = html.gsub(/<[^>]+>/, " ").split.join(" ")

CASES = {
  "AV01" => [-> {
    code = book("gina", "Suite", "2026-07-18", "2026-07-20")
    [code, count("reservations", guest_id: 4, check_in: "2026-07-18", status: "Confirmed")]
  }, [303, 1], [422, 0]],
  "AV02" => [-> {
    code = book("gina", "Suite", "2026-07-19", "2026-07-24")
    [code, count("reservations", room_id: 8, status: "Confirmed")]
  }, [422, 1], [303, 2]],
  "CP01" => [-> {
    code = book("gwen", "Standard", "2026-07-27", "2026-07-29", guests: 3)
    [code, count("reservations", guest_id: 6, guests: 3)]
  }, [422, 0], [303, 1]],
  "PR01" => [-> {
    book("gwen", "Standard", "2026-07-16", "2026-07-18")
    find("reservations", guest_id: 6, check_in: "2026-07-16")["room_total_cents"]
  }, 22000, 24000],
  "PR02" => [-> {
    book("gwen", "Standard", "2026-07-27", "2026-08-03")
    r = find("reservations", guest_id: 6, check_in: "2026-07-27")
    [r["long_stay_cents"], r["total_cents"]]
  }, [7400, 66600], [0, 74000]],
  "CX01" => [-> {
    login("gemma").post("/reservations/5/cancel")
    r = find("reservations", id: 5)
    [r["status"], r["refund_cents"]]
  }, ["Cancelled", 6000], ["Cancelled", 3000]],
  "CX02" => [-> {
    code = login("gil").post("/reservations/1/cancel").status
    [code, find("reservations", id: 1)["status"]]
  }, [422, "Checked in"], [303, "Cancelled"]],
  "CI01" => [-> {
    code = login("fred").post("/reservations/3/checkin").status
    [code, find("reservations", id: 3)["status"]]
  }, [422, "Confirmed"], [303, "Checked in"]],
  "CO01" => [-> {
    login("fred").post("/reservations/1/checkout")
    find("reservations", id: 1)["balance_paid_cents"]
  }, 147130, 181850],
  "LY01" => [-> {
    login("fred").post("/reservations/1/checkout")
    [find("reservations", id: 1)["points_earned"], find("users", id: 7)["points"]]
  }, [1736, 7736], [1818, 7818]],
  "LY02" => [-> {
    code = book("gus", "Standard", "2026-08-10", "2026-08-12", redeem: 1000)
    [code, find("users", id: 5)["points"]]
  }, [422, 800], [303, -200]],
  "HK01" => [-> {
    login("fred").post("/reservations/1/checkout")
    plain(login("hilda").get("/").body).include?("Mark room 301 clean") ? find("rooms", id: 8)["status"] : "not listed"
  }, "Dirty", "not listed"],
  "PV01" => [-> {
    r = login("gus").get("/reservations/2")
    [r.status, plain(r.body).include?("Gwen Gold")]
  }, [403, false], [200, true]]
}.freeze

def run(bugs)
  ENV["STAYHAVEN_BUGS"] = bugs
  DB.reset
  yield
end

def crawl
  ENV["STAYHAVEN_BUGS"] = "all"
  DB.reset
  pages = ["/", "/rooms", "/availability", "/availability?check_in=2026-07-17&check_out=2026-07-25", "/availability?check_in=x",
           "/reservations", "/reservations/new", "/notifications", "/audit", "/reservations/999", "/nope"]
  pages += (1..9).map { |i| "/reservations/#{i}" }
  bad = []
  %w[ada fred hilda gina gus gwen gil gemma].each do |u|
    c = login(u)
    pages.each { |p| (code = c.get(p).status) >= 500 && bad << [u, p, code] }
  end
  bad
end

ids = Bugs::ALL_IDS
abort "bugs.json and selfcheck disagree" unless ids.sort == CASES.keys.sort
fails = 0
puts format("%-5s %-28s %-28s %s", "bug", "clean", "bug on", "result")
ids.each do |id|
  fn, clean_exp, bug_exp = CASES[id]
  clean = run("") { fn.call }
  buggy = run(id) { fn.call }
  others = run((ids - [id]).join(",")) { fn.call }
  ok = clean == clean_exp && buggy == bug_exp && others == clean_exp
  fails += 1 unless ok
  puts format("%-5s %-28s %-28s %s", id, clean.inspect, buggy.inspect, ok ? "PASS" : "FAIL (others-on: #{others.inspect})")
end
bad = crawl
puts "all-bugs crawl: #{bad.empty? ? 'PASS (no 5xx)' : "FAIL #{bad}"}"
fails += 1 unless bad.empty?
puts "\n#{fails.zero? ? 'ALL PASS' : "#{fails} FAILURE(S)"}"
exit(fails.zero? ? 0 : 1)
