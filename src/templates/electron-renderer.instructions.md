# Electron renderer

Directories: {{RENDERER_PATHS}}

- Assume zero privilege. Talk to the main process only through the preload `window.*API`. Do not import `electron` or Node built-ins.
- On component or hook unmount, call every cleanup function returned by IPC or event subscriptions.
- Do not store tokens, cookies, or secrets in `localStorage`, `sessionStorage`, or a renderer global store.
- Model loading, error, and disconnected states explicitly. Do not wait for the main process with timers or `requestAnimationFrame`.
- Extract business decisions into named pure functions or custom hooks so they can be unit-tested without mounting large UI components.
