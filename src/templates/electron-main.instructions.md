# Electron main process

Directories: {{MAIN_PATHS}}

- Keep `contextIsolation: true` and `nodeIntegration: false`. Lock both with an entry test. Do not add windows, `webview` tags, or extra preloads that relax this policy.
- IPC contract types describe a well-behaved renderer. Handlers must still validate argument shape, size, and allowed values at the entry boundary.
- Never pass a renderer-supplied file path straight to `fs` or `shell`. Use a main-process ID map, a main-process native dialog, or resolve into a whitelist root and reject escapes.
- Allow navigation only to trusted app document URLs. Deny new windows and permission requests by default. Open whitelist external links in the system browser. Test both allow and deny paths.
- Keep tokens, cookies, and secrets in `safeStorage` or main-process memory. Never send them to the renderer.
- Fix races and lifecycle bugs with explicit state transitions. Do not paper over them with `setTimeout`.
