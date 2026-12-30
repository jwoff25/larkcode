# PHP

Commands

- Setup `composer install --no-interaction`, test `vendor/bin/phpunit` (or `vendor/bin/pest`, `php artisan test`). One file: `vendor/bin/phpunit tests/OrderTest.php`.
- There is no compile step. When the project has PHPStan or Psalm, that is the build check; `php -l file.php` checks one file's syntax.
- Classes load through `autoload` in composer.json (PSR-4): the namespace and file name match exactly, also in upper and lower case, which a Mac forgives and Linux doesn't. After changing `autoload`, run `composer dump-autoload`. Put `require __DIR__ . '/../vendor/autoload.php'` in the entry point.
- `require.php` and needed extensions (`ext-pdo`) are in composer.json. Don't use syntax newer than that version.

Watch out for

- `declare(strict_types=1);` first in every file, types on parameters, returns and properties. A nullable parameter is written `?Foo $x = null`: leaving out the `?` is deprecated since 8.4.
- Compare with `===`; `in_array` and `array_search` need `true` as third argument. `strpos` gives 0 for a match at the start: use `str_contains` or `str_starts_with`.
- `empty("0")` is true. `$a ?? $b` for a missing key, not `?:`.
- `foreach ($xs as &$x)` leaves `$x` tied to the last item: `unset($x)` afterwards, or don't use a reference. `array_filter` keeps the keys: `array_values` before you encode a list as JSON.
- `json_decode($s, true, flags: JSON_THROW_ON_ERROR)`; otherwise a fault is just null.
- SQL only through prepared statements. Escape on output with `htmlspecialchars` (Blade and Twig do it by themselves). `password_hash` and `password_verify`; `random_bytes`, not `rand`. No `unserialize` on outside data.
- Give uploads a name of your own and check their type; keep them outside the public folder. Only `public/` is served.
- Nothing may be printed before `header()` or `session_start()`; leave out the closing `?>`. `exit` after a redirect.
- Strings are bytes: `mb_strlen` and `mb_substr`. Money is whole cents. `DateTimeImmutable` with an explicit time zone.
- Laravel: validate in a form request, `$fillable` on models, `with()` against a query per row, `config()` and not `env()` outside config files. Old migrations are never edited.

Tests

- PHPUnit 12 reads only attributes (`#[Test]`, `#[DataProvider('cases')]`), not `@test` comments; data providers are public and static.
- Extend `PHPUnit\Framework\TestCase`, and name files `*Test.php`.

Doc comments: PHPDoc for what types can't say (`@param list<Order> $orders`, `@throws`). Style: PSR-12.
