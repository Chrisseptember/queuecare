# QueueCare — Clinic Appointment System & Queue

QueueCare is a Node.js/Express clinic appointment and queue management application with JSON persistence (`queuecare-db.json`), Jest/Supertest API tests, and Playwright UI tests.

## Prerequisites

- **Node.js:** v18+ (LTS recommended; check with `node -v`)
- **npm:** Included with Node.js
- **Browser (UI tests):** Chromium installed via Playwright (`npx playwright install chromium`)
- **Windows / PowerShell note:** If PowerShell blocks `.ps1` wrappers, use `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`, `npm.cmd` / `npx.cmd`, or Git Bash.

## Installation

```bash
npm install
npx playwright install chromium

