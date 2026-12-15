# How frontdesk reads environment variables

The service reads the environment in one place: `loadConfig` in `src/config.ts`. Every other module takes a `Config` value, and tests pass `loadConfig` a plain object so nothing reads the real environment.

One exception: `hooks/frontdesk-stop.py` is a stand-alone script that Claude Code runs, so it cannot import the config. It reads `FRONTDESK_HOME` itself, with the same default as `loadConfig`.

Default taken by the agent on 2026-12-03 while the owner was away. Change it here if you want a different rule.
