# Java

Commands

- Prefer the wrapper in the project. Maven: setup `./mvnw -q -B dependency:go-offline`, build `./mvnw -q -B test-compile`, test `./mvnw -q -B test`; one class: `-Dtest=OrderTest`. Gradle: build `./gradlew testClasses`, test `./gradlew test`; one class: `--tests '*OrderTest'`.
- A wrapper's jar is binary, so it can't be written by hand. In a new project without one, use the installed `mvn` or `gradle`.
- A build tool can't run on a newer Java than it supports: check the Gradle or Maven plugin version against the JDK. Set the language level once (`maven.compiler.release`, or Gradle's toolchain) to a JDK that is installed.

Setup that breaks tests

- Gradle needs `useJUnitPlatform()` for JUnit 5 and later, and from Gradle 9 `testRuntimeOnly("org.junit.platform:junit-platform-launcher")`. Maven needs a recent Surefire (3 or later), or it finds no tests and still passes. Take all JUnit artifacts from one BOM.
- Sources are in `src/main/java`, tests in `src/test/java`, in the same package; the folder and the public class's name must match the code.

Watch out for

- Compare objects with `equals`, never `==` (strings, `Integer` above 127). Override `equals` and `hashCode` together, or use a record.
- `List.of`, `Map.of` and `Stream.toList()` can't be changed and `List.of` refuses null; copy what a constructor receives with `List.copyOf`.
- `Optional` is for return values, not fields or parameters. Unboxing a null `Integer` throws.
- Open files, connections and result sets in try-with-resources. Never swallow `InterruptedException`: restore the interrupt.
- Money is `BigDecimal` made from a string, compared with `compareTo`. `int` overflows silently: `Math.addExact`.
- Use `java.time`, with `Instant` for moments and an explicit zone; pass a `Clock` in so tests can set it.
- Name the charset when it matters and the `Locale` in `String.format` and `toLowerCase`.
- `PreparedStatement` parameters, never SQL glued together. `SimpleDateFormat` and `HashMap` aren't safe between threads.
- Changing a collection while iterating over it throws: use `removeIf`.

Tests

- `assertThrows` for errors, `@TempDir` for files, `@ParameterizedTest` for tables of cases. Start a whole Spring context only when the wiring is what you test.

Doc comments: Javadoc.
