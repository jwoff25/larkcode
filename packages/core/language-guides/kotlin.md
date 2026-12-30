# Kotlin

Commands

- Gradle through the project's wrapper: build `./gradlew testClasses` (Android: `./gradlew assembleDebug`), test `./gradlew test` (Android: `./gradlew testDebugUnitTest`; tests on a device need an emulator). One class: `--tests '*OrderTest'`.
- A wrapper's jar is binary, so it can't be written by hand. In a new project without one, use the installed `gradle`.
- The Kotlin, Gradle, Android plugin, KSP and Compose versions depend on each other: change them together, by their compatibility tables. The Compose compiler is a Kotlin plugin (`org.jetbrains.kotlin.plugin.compose`) with Kotlin's own version.
- Set `kotlin { jvmToolchain(n) }` to a JDK that is installed. Tests need `useJUnitPlatform()` and `testImplementation(kotlin("test"))`.

Watch out for

- No `!!`: use `?:`, `?.let`, `requireNotNull` with a message, or a type that can't be null. Values from Java may be null although the compiler doesn't say so.
- `List` is read-only, not unchangeable: someone else may hold it as a `MutableList`. Expose `StateFlow` and `List`, keep the mutable one private.
- `data class` equality covers only the constructor's properties, and compares arrays by identity.
- Coroutines: no `GlobalScope`, and `runBlocking` only in `main`. Catching `Exception` or using `runCatching` around a suspend call also catches `CancellationException`: rethrow it. Blocking work goes in `withContext(Dispatchers.IO)`.
- A `when` over a sealed type or enum lists every case, without `else`, so a new case fails to compile.
- `lateinit` throws when it is read too early; `by lazy` is often better.
- Android: state that must outlive a rotation is in a `ViewModel` or `rememberSaveable`; collect flows with the lifecycle; strings in resources. In Compose, keep composables free of side effects (`LaunchedEffect` and the like), and give list items keys.

Tests

- `runTest` with virtual time for coroutines, and inject the dispatcher; set `Dispatchers.setMain` for a `ViewModel`. Test logic on the JVM, not on a device.

Doc comments: KDoc. Style: the official one; `val` rather than `var`.
