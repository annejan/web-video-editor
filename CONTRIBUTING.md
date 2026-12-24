# Contributing

Bug reports and changes are welcome.

**Report a bug:** use the [form](https://github.com/annejan/web-video-editor/issues/new/choose). Give the version from
Help > About, your browser and system, and the steps. If it concerns one file, the output of `ffprobe` on it helps.

**Send a change:**

1. For anything large, open an issue first.
2. Read [DESIGN.md](DESIGN.md). Its hard rules are not negotiable: no server, no network requests after loading, nothing that
   the site's Content-Security-Policy forbids, and no new runtime dependencies.
3. Add a test that fails without your change. Run `npm run typecheck`, `npm test` and `npm run test:e2e`.
4. Describe what users will notice under "Unreleased" in [CHANGELOG.md](CHANGELOG.md).
