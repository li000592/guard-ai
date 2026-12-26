<!-- guard-ai:drogon-multi-product:start -->
## 3. Multi-Product Hardware Isolation
- **Capability over identity**: Do not branch on product/board names in `core/` or `hal/`. Express differences as data and `hal/` interfaces.
- **No shared-layer platform includes**: `core/` and `hal/` must not `#include` `platforms/`. `platforms/<A>/` must not include `platforms/<B>/`.
- **No product macros in shared layers**: `core/` and `hal/` must not `#if` / `#ifdef` / `#ifndef` `PRODUCT_*`, `BOARD_*`, `SKU_*`, or `HW_REV_*`.
- **Explicit controller registration**: Hardware-dependent controllers use `drogon::HttpController<T, false>` and are registered only when the active product supports them.
<!-- guard-ai:drogon-multi-product:end -->
