# Contributing to BLACKICE

Bug reports, questions, and pull requests are welcome.

## Report a bug

[Open an issue](https://github.com/MoonlightClarity/BLACKICE/issues/new/choose) with your BLACKICE version, Windows version, the model route you used, and the steps that led to the problem. Crash logs are in `%APPDATA%\Relay\crash-logs`. They can contain private file paths, so check them before posting.

## Run it from source

You need 64-bit Windows, Node.js 22.23.5 or newer, and Git.

```powershell
git clone https://github.com/MoonlightClarity/BLACKICE.git
cd BLACKICE
npm ci
npm run desktop
```

If PowerShell blocks `npm.ps1`, use `npm.cmd`.

## Send a pull request

1. For a large change, open an issue first so we can agree on the approach.
2. Read the [development instructions](AGENTS.md), and the [frontend guide](docs/frontend-development.md) for UI work.
3. Keep the change focused, and add or update tests for changed behavior.
4. Run `npm test`, plus `npm run docs:check` if you edited documentation.
5. Say what you changed and how you tested it.

Documentation fixes and reports from local-model setups are good first contributions.
