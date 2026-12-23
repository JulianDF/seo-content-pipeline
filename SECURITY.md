# Security policy

## Reporting a problem

Please report a security problem privately. On the repository's GitHub page, open the Security tab and choose "Report a vulnerability" to create a private security advisory. Do not open a public issue for a vulnerability.

Include what you found, the version (`GET /api/health` returns it), the steps to reproduce it and what an attacker could do. Do not include real API keys, passwords or content from a live installation.

## Scope

In scope: the application in this repository, its Docker setup and its scripts.

Out of scope: your WordPress site, your reverse proxy, your Postgres host and the model providers' services. Problems in how you deploy the app (for example exposing it without HTTPS) are configuration issues, but a documentation fix is welcome.

## Supported versions

This project is at version 0.1.0. Only the latest commit on the main branch is maintained.

## Notes for operators

- Keep `APP_SECRET` private and backed up. It protects stored API keys and connection secrets.
- By default the app is published on `127.0.0.1` only. Put a TLS reverse proxy in front of it before you expose it, and set `APP_BASE_URL` and `TRUST_PROXY`.
- Backups hold all your content and the encrypted secrets. Keep them private.
- The security model is described in the "Security notes" section of the README.
