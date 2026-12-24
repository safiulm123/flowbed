# Schema, seed, connection and the fixed clock for Stayhaven. `ruby app/db.rb` resets the database.
require "sqlite3"
require "date"
require "openssl"
require "securerandom"

module DB
  HERE = __dir__
  PASSWORD = "Stayhaven!2026"

  module_function

  def path
    ENV["STAYHAVEN_DB"] || File.join(HERE, "data", "stayhaven.db")
  end

  def today
    Date.iso8601(ENV["STAYHAVEN_NOW"] || "2026-07-14")
  rescue ArgumentError
    Date.new(2026, 7, 14)
  end

  def connect
    c = SQLite3::Database.new(path)
    c.results_as_hash = true
    c.execute("PRAGMA foreign_keys = ON")
    c.busy_timeout = 5000
    c
  end

  def hash_password(pw)
    salt = SecureRandom.random_bytes(8)
    key = OpenSSL::KDF.pbkdf2_hmac(pw, salt: salt, iterations: 10_000, length: 32, hash: "sha256")
    salt.unpack1("H*") + "$" + key.unpack1("H*")
  end

  def check_password(stored, pw)
    salt_hex, key_hex = stored.to_s.split("$", 2)
    return false unless salt_hex && key_hex
    key = OpenSSL::KDF.pbkdf2_hmac(pw.to_s, salt: [salt_hex].pack("H*"), iterations: 10_000, length: 32, hash: "sha256")
    OpenSSL.fixed_length_secure_compare(key, [key_hex].pack("H*"))
  end

  SCHEMA = <<~SQL
    DROP TABLE IF EXISTS audit;
    DROP TABLE IF EXISTS notifications;
    DROP TABLE IF EXISTS charges;
    DROP TABLE IF EXISTS reservations;
    DROP TABLE IF EXISTS rooms;
    DROP TABLE IF EXISTS users;
    CREATE TABLE users (
      id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','frontdesk','housekeeping','guest')), password TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE rooms (
      id INTEGER PRIMARY KEY, number TEXT UNIQUE NOT NULL, type TEXT NOT NULL CHECK (type IN ('Standard','Deluxe','Suite')),
      capacity INTEGER NOT NULL, rate_cents INTEGER NOT NULL, status TEXT NOT NULL CHECK (status IN ('Clean','Dirty')));
    CREATE TABLE reservations (
      id INTEGER PRIMARY KEY, guest_id INTEGER NOT NULL REFERENCES users(id), room_id INTEGER NOT NULL REFERENCES rooms(id),
      check_in TEXT NOT NULL, check_out TEXT NOT NULL, guests INTEGER NOT NULL, nights INTEGER NOT NULL,
      room_total_cents INTEGER NOT NULL, long_stay_cents INTEGER NOT NULL DEFAULT 0, points_redeemed INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL, deposit_cents INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('Confirmed','Checked in','Checked out','Cancelled')),
      refund_cents INTEGER, balance_paid_cents INTEGER, points_earned INTEGER, created_on TEXT NOT NULL);
    CREATE TABLE charges (
      id INTEGER PRIMARY KEY, reservation_id INTEGER NOT NULL REFERENCES reservations(id), kind TEXT NOT NULL,
      amount_cents INTEGER NOT NULL, added_by INTEGER NOT NULL REFERENCES users(id), added_on TEXT NOT NULL);
    CREATE TABLE notifications (
      id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), message TEXT NOT NULL, created_on TEXT NOT NULL);
    CREATE TABLE audit (
      id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL REFERENCES users(id), action TEXT NOT NULL, entity TEXT NOT NULL,
      entity_id INTEGER NOT NULL, before TEXT, after TEXT, created_on TEXT NOT NULL);
  SQL

  USERS = [
    ["ada", "Ada Admin", "admin", 0], ["fred", "Fred Fisher", "frontdesk", 0], ["hilda", "Hilda Hart", "housekeeping", 0],
    ["gina", "Gina Gray", "guest", 2500], ["gus", "Gus Green", "guest", 800], ["gwen", "Gwen Gold", "guest", 0],
    ["gil", "Gil Garner", "guest", 6000], ["gemma", "Gemma Grant", "guest", 1200]
  ].freeze

  ROOMS = [
    ["101", "Standard", 2, 10000, "Clean"], ["102", "Standard", 2, 10000, "Dirty"], ["103", "Standard", 2, 10000, "Clean"],
    ["104", "Standard", 2, 10000, "Clean"], ["201", "Deluxe", 3, 16000, "Clean"], ["202", "Deluxe", 3, 16000, "Clean"],
    ["203", "Deluxe", 3, 16000, "Dirty"], ["301", "Suite", 4, 28000, "Clean"]
  ].freeze

  # guest, room, in, out, guests, nights, room total, total, deposit, status, refund, balance paid, points earned
  RESERVATIONS = [
    [7, 8, "2026-07-12", "2026-07-18", 2, 6, 173600, 173600, 34720, "Checked in", nil, nil, nil],
    [6, 8, "2026-07-20", "2026-07-23", 2, 3, 84000, 84000, 16800, "Confirmed", nil, nil, nil],
    [4, 2, "2026-07-14", "2026-07-16", 1, 2, 20000, 20000, 4000, "Confirmed", nil, nil, nil],
    [5, 5, "2026-07-14", "2026-07-17", 2, 3, 48000, 48000, 9600, "Confirmed", nil, nil, nil],
    [8, 1, "2026-07-21", "2026-07-24", 2, 3, 30000, 30000, 6000, "Confirmed", nil, nil, nil],
    [5, 6, "2026-07-16", "2026-07-19", 3, 3, 54400, 54400, 10880, "Confirmed", nil, nil, nil],
    [4, 3, "2026-07-10", "2026-07-12", 2, 2, 24000, 24000, 4800, "Checked out", nil, 22200, 240],
    [7, 7, "2026-07-13", "2026-07-14", 1, 1, 16000, 16000, 3200, "Checked out", nil, 13900, 160],
    [8, 4, "2026-07-25", "2026-07-28", 2, 3, 32000, 32000, 6400, "Cancelled", 6400, nil, nil]
  ].freeze

  def reset
    File.delete(path) if File.exist?(path)
    Dir.mkdir(File.dirname(path)) unless Dir.exist?(File.dirname(path))
    c = connect
    c.execute_batch(SCHEMA)
    c.transaction do
      USERS.each { |u, n, r, p| c.execute("INSERT INTO users (username,name,role,password,points) VALUES (?,?,?,?,?)", [u, n, r, hash_password(PASSWORD), p]) }
      ROOMS.each { |r| c.execute("INSERT INTO rooms (number,type,capacity,rate_cents,status) VALUES (?,?,?,?,?)", r) }
      RESERVATIONS.each do |r|
        c.execute("INSERT INTO reservations (guest_id,room_id,check_in,check_out,guests,nights,room_total_cents,total_cents,deposit_cents," \
                  "status,refund_cents,balance_paid_cents,points_earned,created_on) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'2026-06-01')", r)
      end
      [[1, "Minibar", 2450], [1, "Room service", 5800], [7, "Parking", 3000], [8, "Minibar", 1100]].each do |rid, k, a|
        c.execute("INSERT INTO charges (reservation_id,kind,amount_cents,added_by,added_on) VALUES (?,?,?,2,'2026-07-13')", [rid, k, a])
      end
      c.execute("INSERT INTO notifications (user_id,message,created_on) VALUES (6,'Reservation #2 confirmed: Suite 2026-07-20 to 2026-07-23','2026-06-01')")
    end
    c.close
  end
end

if $PROGRAM_NAME == __FILE__
  DB.reset
  puts "Database reset: #{DB.path}"
end
