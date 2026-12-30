# Dart and Flutter

Commands

- Flutter: setup `flutter pub get`, build check `flutter analyze`, test `flutter test`. Plain Dart: `dart pub get`, `dart analyze`, `dart test`. One file: `flutter test test/cart_test.dart`.
- `flutter analyze` also fails on infos; `--no-fatal-infos` if the project already has some. A full `flutter build` needs the platform's own tools, so it isn't a quick check.
- pubspec.yaml: indentation matters, every asset and font is listed, and the SDK constraint decides the language features. Packages for tests go under `dev_dependencies`.
- Generated files (`*.g.dart`, `*.freezed.dart`) come from `dart run build_runner build`: never write them by hand, and prefer plain code when the project has no generator yet.
- The platform folders (`android/`, `ios/`, `web/`) come from `flutter create .`; don't write them from memory.

Watch out for

- No `!` or `late` to silence null safety: handle the null. `as` on decoded JSON throws: check the shape, and remember that a whole number arrives as `int` where you expect `double` (`(x as num).toDouble()`).
- Await every future or mark it `unawaited`. After an `await`, check `mounted` (or `context.mounted`) before `setState` or using the context.
- `dispose` controllers, focus nodes, timers and stream subscriptions.
- `build` can run at any moment: no requests, no new controllers or futures in it. Make a `FutureBuilder`'s future in `initState`.
- `const` constructors where possible, keys on items that can move, `ListView.builder` for long lists.
- A list inside an unbounded `Column` or `Row` fails to lay out: `Expanded` or `Flexible`. Text overflows on small screens and with large text settings: try both.
- `List` and `Map` compare by identity: `listEquals`, or a class with `==` and `hashCode`.
- Heavy work blocks the UI: `Isolate.run`. `dart:io` doesn't exist on the web.
- State management: keep to the one the project has.

Tests

- `testWidgets` with `pumpWidget`, wrapped in a `MaterialApp`; `pump(duration)` for time, as `pumpAndSettle` never ends with an endless animation. Real HTTP calls fail in widget tests: pass in a fake client.

Doc comments: `///`. `dart format` decides the layout.
