# The ONLY place planted bugs are switched. STAYHAVEN_BUGS=AV01,CO01 | all | unset (clean).
require "json"

module Bugs
  ALL_IDS = JSON.parse(File.read(File.join(__dir__, "..", "spec", "bugs.json"))).map { |b| b["id"] }.freeze

  module_function

  def active
    raw = ENV.fetch("STAYHAVEN_BUGS", "").strip
    return [] if raw.empty?
    return ALL_IDS.dup if raw.casecmp?("all")
    wanted = raw.split(",").map { |s| s.strip.upcase }
    ALL_IDS.select { |id| wanted.include?(id) }
  end

  def on(id)
    active.include?(id)
  end
end
