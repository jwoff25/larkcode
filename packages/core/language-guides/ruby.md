# Ruby

Commands

- Setup `bundle install`, then everything through Bundler: `bundle exec rspec`, `bundle exec rake test`, in Rails `bin/rails test`. One file: `bundle exec rspec spec/order_spec.rb`, `bundle exec ruby -Itest test/order_test.rb`, `bin/rails test test/models/order_test.rb`.
- There is no compile step: `ruby -c file.rb` checks one file's syntax; RuboCop when the project has it. In Rails, `bin/rails zeitwerk:check` finds files whose name doesn't match their constant.
- Libraries that used to come with Ruby are leaving it and have to be in the Gemfile: `csv`, `bigdecimal`, `base64` and `mutex_m` since 3.4, `ostruct`, `logger` and `benchmark` since 4.0. `minitest` and `rake` have to be in it too.
- Rails tests need the database: `bin/rails db:test:prepare`.

Watch out for

- Only `nil` and `false` are false; 0 and "" are true. `Integer("12")` raises on bad input, `"12abc".to_i` gives 12 and `"abc".to_i` gives 0.
- `Hash.new([])` shares one array between all keys: `Hash.new { |h, k| h[k] = [] }`. `Array.new(3, [])` does the same.
- Methods with `!` change the object, and many return nil when nothing changed: don't chain them. Start files with `# frozen_string_literal: true` and don't change strings in place.
- `rescue => e` catches StandardError; never rescue `Exception`. Don't leave a rescue empty.
- A private method after `private`; `private` has no effect on `def self.x`.
- `system("cmd", arg)` with separate arguments, never a string with outside text in it. No `eval`, `send` or `constantize` on input. `YAML.safe_load`.
- Keyword arguments and hashes aren't the same thing: pass `**options`.
- Money is BigDecimal or whole cents. In Rails, `Time.current` and `Date.current`, not `Time.now`.
- Rails: strong parameters on every write; `includes` against a query per row; a database constraint or unique index behind each uniqueness validation; `find_each` for many rows; no `update_all` or `delete` where callbacks matter. Migrations can be undone, and old ones are never edited. `null: false` on a full table needs a default.

Tests

- Follow what is there, RSpec or Minitest. Each test makes its own data; `travel_to` for time in Rails. Tests run in random order.

Doc comments: YARD (`@param`, `@return`) when the project uses it, else a short comment above the method.
