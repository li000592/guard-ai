<!-- guard-ai:drogon-cpp-rules:start -->
# C++ / Drogon Engineering Guardrails

Directory names below are defaults. Override them in `guard.config.mjs` `dirs` (`unitTests`, `core`, `hal`, `infra`, `platforms`) instead of moving files to match the tool.

## 1. Drogon Event Loop, Async IO & Coroutines
- **No blocking on IO threads**: Never call `execSqlSync`, `execCommandSync`, `drogon::sync_wait`, `std::this_thread::sleep_for`, or `.get()` / `.wait()` inside controllers, filters, middleware, or coroutines. Use `co_await` (`execSqlCoro`, `execCommandCoro`, `sendRequestCoro`).
- **Coroutine lifetime**: Capture `TEST_CTX` by value (`[TEST_CTX]`). Never pass `[&]` into `sendRequest`, `execSqlAsync`, `execCommandAsync`, `async_run`, or loop callbacks.
- **SQL / Redis**: Prefer parameterized async APIs. `getFastDbClient()` / `getFastRedisClient()` plus a sync call deadlocks the IO loop.

## 2. Thin `infra/` Wrappers
- Keep `infra/` wrappers thin: strip dangerous sync overloads; do not invent a second framework.
- Do not bypass `infra/` wrappers from controllers or `core/` just to call a blocking Drogon API.

{{MULTI_PRODUCT_RULES}}
## {{TEST_SECTION}}. Testing Division & Integrity (GTest vs. DrogonTest)
- **GTest in `tests/unit/`**: `core/` logic only. Must not `#include <drogon/...>`.
- **DrogonTest in HTTP / integration tests**: controllers, filters, and `co_await` flows. `drogon::sync_wait` is allowed there.
- **Do not mix** `gtest/gtest.h` and `drogon/drogon_test.h` in the same test file.
- Use `CO_REQUIRE*` (not `REQUIRE*`) inside coroutine bodies. Empty or `#if 0` / `DISABLED_` cases are forbidden.

## {{GATE_SECTION}}. Suppression & Verification Gate
- Never use bare `NOLINT`, `NOLINTNEXTLINE`, or wildcards. Name the exact check; `NOLINTBEGIN(check)` needs a matching `NOLINTEND(check)`.
- Before finishing a change, `gai check` (runs `gai lint`, `gai integrity`, `clang-tidy` when `compile_commands.json` is present, and doc path checks) must exit with 0 failures.
<!-- guard-ai:drogon-cpp-rules:end -->
