# Contributing to BLACKICE

Thank you for your interest in contributing to BLACKICE! Bug reports, documentation improvements, local-model test reports, and pull requests are all welcome.

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating. For security vulnerabilities, see [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Report a Bug or Request a Feature

- **Bugs:** [Open a bug report](https://github.com/MoonlightClarity/BLACKICE/issues/new?template=bug_report.yml) with your BLACKICE version, Windows version, model route, and exact reproduction steps. Crash logs live in `%APPDATA%\Relay\crash-logs`—check them for private file paths before posting.
- **Features:** [Open a feature request](https://github.com/MoonlightClarity/BLACKICE/issues/new?template=feature_request.yml) or start a thread in [GitHub Discussions](https://github.com/MoonlightClarity/BLACKICE/discussions).
- **Good first contributions:** Browse open [`good first issue`](https://github.com/MoonlightClarity/BLACKICE/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) items, documentation fixes, or local-model setup reports.

## Set Up Your Development Environment

Requirements: **64-bit Windows**, **Node.js 22.23.5 or newer**, and **Git**.

```powershell
git clone https://github.com/MoonlightClarity/BLACKICE.git
cd BLACKICE
npm ci
npm run desktop
```

If PowerShell execution policy blocks `npm.ps1`, use `npm.cmd`.

## Submitting a Pull Request

1. **Discuss large changes first:** Open an issue before starting a major feature or refactor so we can align on the approach.
2. **Read the architecture guides:** Review [AGENTS.md](AGENTS.md) before modifying runtime code, and [docs/frontend-development.md](docs/frontend-development.md) for UI changes.
3. **Create a focused branch:**
   ```powershell
   git checkout -b fix/short-description
   ```
4. **Make your changes and add tests:** Keep pull requests focused on one change and add or update tests for changed behavior.
5. **Run verification checks:**
   ```powershell
   npm test
   npm run docs:check
   ```
6. **Stage only the files you intentionally changed** (avoid greedy commands like `git add .` so scratch files are never committed):
   ```powershell
   git status
   git add <file1> <file2>
   git commit -m "Describe what changed and why"
   git push -u origin fix/short-description
   ```
7. **Open a Pull Request:** Summarize what changed, why, and how you tested it.
