# Contributing

Install Node.js 22.13 or later, npm, Python 3 and tmux. On macOS, install the Xcode Command Line Tools if a native dependency needs to compile. Install a compatible Chrome or Chromium for host-mode browser tests. See the [desktop quickstart](README.md#desktop-app) for setup.

From the repository root, run the same source checks used by CI.

```sh
npm ci
npx --no-install playwright install chromium
npm run lint
npm run build
npm test
```

On Linux, use `npx --no-install playwright install --with-deps chromium` if system browser libraries are missing. Keep the Chromium sandbox enabled for host-mode tests. Run `npm run test:desktop` on macOS for Electron utility-process, PTY and recovery checks. See [verification](docs/verification.md) for isolation and additional test choices.

Keep changes focused. Add regression coverage for behavior changes and update the related [implementation status](docs/implementation-status.md) and plan. Test with disposable workspace state, ports and tmux sockets. Use invented examples and redact logs. Keep real connection settings, credentials and provider transcripts out of issues and commits.

Use the [private reporting process](SECURITY.md) for security issues and follow the [Code of Conduct](CODE_OF_CONDUCT.md) when participating.
