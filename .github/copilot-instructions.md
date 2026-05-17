# Copilot instructions for this repository

## Project context

This repository is for the `2026人工智能实践课程期末项目` and is currently being built incrementally.
The target system is **bridgeNode**, a distributed remote compute scheduling architecture with clear component boundaries.

## System architecture

The system consists of three components with explicit responsibilities:

1. **Web Client (`web/`)**: frontend SPA and terminal UI surface.
2. **Bridge Server (`bridge/`)**: relay/signaling service.
3. **Host Agent (`host/`)**: local compute executor and shell/runtime integration.

Keep shared contracts/protocol behavior aligned across `web`, `bridge`, and `host`.

## OS/runtime constraints

- Treat host-side execution as Windows-first where interactive terminal behavior matters.
- For interactive CLI sessions on Windows, use PTY/ConPTY-compatible handling (for example, `node-pty` on Node runtimes) rather than simple non-interactive command piping.
- Preserve ANSI stream integrity when forwarding terminal output.
- Handle cross-platform path serialization carefully when exchanging filesystem data between components (`path.win32`/equivalent on Windows paths).

## Network behavior constraints

- Keep relay/control traffic low-latency and direct between host and bridge.
- Route AI/API traffic through configured proxy settings only for the spawned CLI/tool processes that need it.

## Working directories (local only)

- Use `/prompts` to store records of user prompts and Copilot responses when the user asks to move the project forward.
- Use `/snapshots` to store requested snapshots of main directories.
- These directories are local workspace artifacts and are ignored by git.

## Recording rule

When the user asks to continue/forward project work, record that prompt and the corresponding Copilot response in `/prompts` for that turn.

## Snapshot rule

When the user explicitly asks for a snapshot, create one under `/snapshots` covering the main directories:

- `bridge/`
- `host/`
- `web/`

## Implementation conventions

- Before coding, confirm which component is being changed (`web`, `bridge`, or `host`) and keep OS-specific behavior consistent with that component.
- Prefer fully integrated implementation changes over placeholder stubs for requested functionality.
- For long-lived shell/session features in `host`, enforce explicit process cleanup so child shells/CLIs are not orphaned.
