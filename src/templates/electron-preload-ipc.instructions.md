# Electron preload and IPC

Directories: {{PRELOAD_PATHS}}

- Expose named, domain-sized objects through `contextBridge.exposeInMainWorld`. Never expose `ipcRenderer`, `require`, Node modules, or a wildcard function that accepts arbitrary channel names.
- Every event `subscribe` method must return an `unsubscribe` function. The renderer must call it on unload.
- Channel changes are atomic in one diff: constants → type contract → main handler + argument validation → preload forwarder → renderer caller (and dev stub) → tests on both sides.
- Do not use `as` or `!` on cross-bridge payloads. Narrow from `unknown` first, then pass typed values inward.
- Keep preload as a thin forwarder. No retained state, file I/O, network, or `shell` work.
- Main-process handlers must verify `event.senderFrame` belongs to a registered window's main frame and a trusted document URL.
