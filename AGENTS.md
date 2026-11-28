# Repository guidance

- Keep BRUNATA credentials, sessions, personal readings, exports, setup codes, passkeys, and backup data out of the repository and published artifacts. Use synthetic tests.
- Keep BRUNATA access read-only. Reuse its session, respect rate limits, and pause on a sign-in rejection or challenge. Never clear archived readings when collection fails or a portal field disappears.
- Treat BRUNATA estimates and published usage as distinct. Weekly reports summarize published updates and the latest reading period.
- Complete each change by checking it, committing it, pushing it upstream, and deploying it to the VPS. Check the running release and warn before any change that can interrupt existing services.
