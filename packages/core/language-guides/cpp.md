# C and C++

Commands

- With CMake, configuring is the setup: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug`, then build `cmake --build build --parallel`, test `ctest --test-dir build --output-on-failure`. One test: `-R name`. `ctest` passes when it finds no tests: add `--no-tests=error`.
- A small project can use a Makefile: build `make`, test `make test`. Its recipes are indented with tabs.
- Every new .c or .cpp file goes in the target's source list, or it isn't compiled and gives an undefined reference.
- Set the standard (`target_compile_features(app PRIVATE cxx_std_20)`) and warnings (`-Wall -Wextra`, or `/W4` for MSVC) per target. Get libraries with `find_package`, or `FetchContent` with a fixed tag; `FetchContent` needs the network.
- Tests build with `-fsanitize=address,undefined` where the compiler has it, at compile and link: most memory faults show only there. Not together with the thread sanitizer.

Watch out for

- Undefined behaviour passes tests by luck: signed overflow, reading past the end, uninitialised variables, use after free, a missing `return`. Initialise everything.
- C++: no bare `new` and `delete`; use values, `std::vector`, `std::unique_ptr` and RAII. A class that needs a destructor needs its copy and move decided too. Base classes get a virtual destructor.
- `push_back`, `insert` and `erase` make iterators, pointers and references into the container invalid. A `string_view` or `span` must not outlive its data; never return one to a local.
- `v[i]` doesn't check: use `at` for an index from outside. `size()` is unsigned, so `size() - 1` on an empty one is huge.
- C: check every `malloc`, `fopen`, `fread` and `snprintf` result, and free on every path (one `cleanup:` label). `strncpy` may leave out the final zero; never `gets`, `strcpy` or `sprintf`. Pass a buffer's size with it. `char` may be signed: cast to `unsigned char` for `isalpha` and the like.
- Headers have an include guard or `#pragma once`, include what they use, and never say `using namespace`. Non-inline definitions go in one .cpp file.
- Shared data needs a mutex or an atomic; `volatile` isn't for threads. Lock with `std::scoped_lock`.
- Don't trust sizes and byte order across machines: `<cstdint>` types, and read files field by field.

Tests

- Use the project's framework (GoogleTest, Catch2, doctest), registered with `add_test` or `gtest_discover_tests`. Without one, a small program that returns non-zero on failure is enough. Don't rely on `assert`: release builds drop it.

Doc comments: Doxygen style, on the declaration in the header.
