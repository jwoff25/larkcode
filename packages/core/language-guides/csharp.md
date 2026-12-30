# C# and .NET

Commands

- Setup `dotnet restore`, build `dotnet build --no-restore`, test `dotnet test`. One class: `dotnet test --filter FullyQualifiedName~OrderTests` (with VSTest, the default).
- When global.json chooses `Microsoft.Testing.Platform` as the test runner, `dotnet test` takes `--project` or `--solution` instead of a bare path, and the filter options are the test framework's own.
- Set `TargetFramework` to an SDK that is installed (`dotnet --list-sdks`), and turn on `Nullable` and `ImplicitUsings`.
- The solution file (.slnx, or .sln) must name every project, or build and test skip it. A test project needs `Microsoft.NET.Test.Sdk`, the framework and its runner package, and a `ProjectReference` to the code.
- A project takes in every .cs file below its folder: don't put one project inside another's folder.

Watch out for

- `await` all the way up: `.Result` and `.Wait()` can deadlock. `async void` only for event handlers. Accept a `CancellationToken` and pass it on.
- Dispose with `using` or `await using`. Reuse one `HttpClient` (or `IHttpClientFactory`), and check the status code.
- Fix nullable warnings; `!` only hides them. Validate at the edge: JSON can still give null for a type that says it can't.
- A LINQ query runs each time it is read: `ToList()` once when you need it twice. On EF Core, avoid a query per row, and don't use one `DbContext` from two tasks.
- Money is `decimal`. Integer arithmetic overflows silently outside `checked`. `Math.Round` rounds half to even.
- `DateTimeOffset` or UTC for moments; inject `TimeProvider` so tests can set the time.
- Parse and format with `CultureInfo.InvariantCulture`, and compare strings with a `StringComparison`; otherwise it depends on the user's language.
- Dependency injection: a singleton must not hold a scoped service.
- Use records for values, but their equality compares a list inside them by reference. `throw;` keeps the stack trace, `throw ex;` loses it.
- WPF, WinForms and MAUI change controls only on the UI thread. WPF and WinForms build and run only for Windows.

Tests

- xUnit makes a new instance of the class per test and runs classes at the same time: share nothing static. Name each test class like its file, so that it can be run alone. Test methods return `Task`, not `void`. `WebApplicationFactory` tests an API without a port.

Doc comments: `///` XML comments.
