# Swift

Commands

- Packages: setup `swift package resolve`, build `swift build --build-tests`, test `swift test`; one test: `swift test --filter OrderTests`.
- Xcode apps: `xcodebuild -scheme App -destination 'platform=iOS Simulator,name=<one that is installed>' build` (or `test`). They need a Mac with the full Xcode, not only the command line tools.
- A project.pbxproj is easy to break by hand. Put the logic in a package that `swift test` can run, and keep the app target thin. Projects since Xcode 16 can take in a folder's files by themselves; in older ones each new file has to be added to the project.
- `// swift-tools-version:` on the first line of Package.swift decides which features and language mode the package has. An executable target with `@main` has no `main.swift`.

Watch out for

- No `!`, `try!` or `as!` on anything that can fail: `guard let`, `if let`, `throws`. Indexing past the end crashes, and `dict[key]` is optional.
- Swift 6 mode makes data races compile errors. Types that cross between tasks are `Sendable`; UI state is `@MainActor`. Don't silence it with `@unchecked Sendable` or `nonisolated(unsafe)`. New Xcode 26 app projects run on the main actor by default; packages don't unless they say so.
- An actor's state can change across an `await`: check it again afterwards. Long tasks check for cancellation. A continuation is resumed exactly once.
- Closures that are kept (callbacks, timers, Combine) capture `[weak self]`; a struct needs no such thing.
- Arrays, dictionaries and structs are copied when assigned: change the original, not a copy.
- Integer overflow crashes. `count` on a String counts characters and is slow; its indices aren't integers. Money is `Decimal`.
- `Codable` fails on a missing key unless the property is optional: decide what a missing field means. Set the date strategy.
- SwiftUI: `@State` is private and owned by the view; use `@Observable` for models when the deployment target allows. No work in `body`. List items need stable ids, not their index.
- Pictures of a Mac screen without showing a window: an `NSHostingView` in an `NSWindow` never ordered in, layout, one turn of the main run loop, then `cacheDisplay`. `ImageRenderer` leaves out split views and native controls. On macOS 26 a `NavigationSplitView`'s sidebar comes out blank: draw its `NSGlassEffectView`'s `contentView` over it the same way. Keep this code out of the app itself.
- Check that an API exists in the deployment target; otherwise use `if #available`.
- Foundation differs on Linux: networking is in `FoundationNetworking`, and there is no UIKit, AppKit or SwiftUI.

Tests

- Swift Testing (`@Test`, `#expect`, `#require`) for new tests, XCTest for UI and performance tests; both run with `swift test`. Swift Testing runs tests at the same time: share no state. Name each suite like its file, so that it can be run alone.

Doc comments: `///` with `- Parameter`, `- Returns` and `- Throws`.
