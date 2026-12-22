# OSMOSIS, by Service Road

**A multi-tenant AI workspace for running a business:** scheduling, job tickets to invoices, safety, timesheets, finance and an AI assistant that cites its sources. It runs in production on Azure.

**Live demo, no sign-up:** [demo.serviceroad.ca/try](https://demo.serviceroad.ca/try). Pick a role and look around Fairmeasure Instruments, a made-up company running the real app.

This repository is a snapshot of an earlier version, when the product was called Service Road Ops. The pictures and code are from then. See [serviceroad.ca](https://serviceroad.ca) for what it does today.

![Owner home](docs/screens/home-1600.webp)

## What it does

| Area | What's built |
|---|---|
| **Dispatch** | A timeline board for every truck and crew. Bookings are checked before they save: double bookings, lapsed safety tickets, licence class, hours of service and service due are blocked with the reason. "Suggest" ranks trucks and crews by drive time (Azure Maps truck routing) and qualifications. |
| **Field tickets to invoices** | Tickets are written and signed on the phone and work offline. They're checked against each customer's agreed rates before invoicing, and export in QuickBooks' format. |
| **Safety** | Hazard assessments, tailgates, near misses, incidents and corrective actions, plus lone-worker journey check-ins with overdue alerts. |
| **Time and pay** | Timesheets drafted from bookings, tickets and phone clock taps, Alberta overtime rules, and a payroll export. |
| **Finance** | Revenue, receivables and DSO, profit by truck, job and customer with the reason, and a 30/90-day forecast. |
| **AI** | "Ask anything" with role-scoped tools; every answer cites the records it used. Scheduled reports are written from the data, and customer-facing reports wait for a person to approve them. Inbox email is classified and routed, and AI reads photos into records. |
| **Field record** | Phone clock (location only on a tap, under a written policy), job photos, a job story with a cited AI summary, AI day reports, and QR equipment tags and inventory. |
| **Company records** | Documents and photos of paperwork, read into text by AI, with role-filtered search exposed to the assistant. |
| **Facilities** | 125,000 public facility records on a map, each with a full page: whether we work there, contacts and site-visit route planning (best order by truck routing). |
| **Customer portal** | Customers see only their own jobs, tickets, invoices and messages. |

<p>
<img src="docs/screens/board-1600.webp" width="49%" alt="Dispatch board blocking a double booking">
<img src="docs/screens/ratecheck-1600.webp" width="49%" alt="Field ticket flagged against the customer's rate">
</p>
<p>
<img src="docs/screens/story-1600.webp" width="49%" alt="Job story with a cited AI summary">
<img src="docs/screens/profit-1600.webp" width="49%" alt="Profit by truck">
</p>

## Engineering highlights

- **Multi-tenant with a database per company.** A control plane resolves each request to a company, a role and that company's database. Roles are owner, dispatcher, office, sales, field and customer.
- **Permissions are enforced on the server, not hidden in the UI.** One permission table (`worker/src/ops/tenant.ts`) gates every endpoint. A role-matrix script signs in as every role and checks every function against the intended access. The AI assistant goes through the same checks as the person asking.
- **The AI doesn't act on its own.** Every answer must cite record IDs, and money, crews, customers and publishing always wait for a person. Model routing: Claude Haiku for retrieval and filing, Claude Opus for synthesis and reading images, both through Azure AI Foundry, with a cost meter on every call.
- **Audit log.** Every change, including refused ones, and every AI question is recorded per company and exportable by the owner.
- **No-sign-up demo.** Read-only guest sessions per role: the server refuses writes, and AI use is rate-limited per network.
- **Security.** HSTS, a strict CSP with no third-party scripts, frame-ancestors none, passwordless email-code sign-in with attempt limits, and httpOnly sessions.
- **Operations.** Scheduled jobs can run as separate container jobs, each run is recorded with an overdue/failing health endpoint, and there's a written restore procedure plus a pre-deploy smoke test that checks every role.
- **One codebase, two runtimes.** The Hono API was written for Cloudflare Workers and D1, and now runs on Node with PostgreSQL through a small adapter (`worker/src/db/pg.ts`) that keeps the D1 interface and translates SQLite SQL.
- **Public data pipelines.** Daily ingest of public licence records, 125k facility records and road conditions, and a land-survey to GPS converter.

## Stack

TypeScript · Hono · React 19 + Vite · PostgreSQL 16 · Azure Container Apps · Azure AI Foundry (Claude, GPT) · Azure Maps · Azure Communication Services · Web Push · MapLibre GL

About 19,600 lines of TypeScript and 25 schema migrations. A companion native SwiftUI iPhone app talks to the same API.

## Layout

```
worker/src/          API (Hono): routes, auth, AI, connectors, scheduled jobs
worker/src/ops/      one module per area: dispatch, tickets, safety, timesheets, finance, reports, sites, ...
web/src/             React app: one page per area, phone and desktop layouts
server/              Node entry point, security headers, standalone job runner
migrations/          schema (SQLite syntax, converted for Postgres by scripts/pg-migrate.sh)
scripts/             role matrix, smoke test, local database helpers
```

## Running locally

```bash
npm install
scripts/local-db.sh          # local Postgres with the schema
npm run build && npm run build:server
scripts/run-node-local.sh    # http://localhost:8792
npm run check                # typecheck, build, API smoke test
```

API keys come from environment variables (see `server/env.ts`); none are in this repository.

---

Built by [Service Road](https://serviceroad.ca). This is a cleaned public copy for portfolio review: infrastructure identifiers and private history are removed, and the demo uses a fictional company.

© 2026 Service Road. All rights reserved. The source is shared for review, not licensed for reuse.
