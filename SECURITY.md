# Security Policy

## Supported Versions

Security fixes are released on the latest `3.x` Windows release on `main`. Please update to the [latest release](https://github.com/MoonlightClarity/BLACKICE/releases/latest) before reporting an issue.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues or discussions.

Instead, report them privately using one of these channels:

1. **GitHub Security Advisories (preferred):** [Report a vulnerability privately](https://github.com/MoonlightClarity/BLACKICE/security/advisories/new) on this repository.
2. **Email:** Send details to **dylanaoberry@gmail.com** with `[BLACKICE Security]` in the subject line.

Please include:

- A clear description of the vulnerability and its potential impact
- Steps to reproduce or a minimal proof of concept
- Affected BLACKICE version, Windows version, and configuration (e.g., MCP connector, Prompt Gateway, local model runtime, or credential vault)

You can expect an initial acknowledgment within **72 hours** and a follow-up with triage status or a remediation timeline as soon as the issue is reproduced.

## Security Model & Scope Notes

BLACKICE is designed around explicit user authorization and local control:

- **Windows account permissions:** Shell commands and file operations execute with the permissions of the Windows account running BLACKICE. The configured working folder is a default starting directory, not a filesystem sandbox.
- **Remote MCP approval:** Publishing a shared HTTPS MCP endpoint over Tailscale requires explicit user confirmation, and each external client (Gemini, ChatGPT, Claude, or custom MCP apps) receives its own isolated OAuth grant approved by matching request code and callback URL.
- **Credential vault:** Saved website passwords in **Config → Passwords** are encrypted locally and filled directly into browser fields without exposing password text to models.
- **In-scope issues:** OAuth/PKCE bypasses, unauthorized MCP tool execution, credential vault leakage, local loopback privilege/CORS/CSRF bypasses, or unsafe Electron renderer-to-main IPC escalation.
