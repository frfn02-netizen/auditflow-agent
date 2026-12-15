# AuditFlow Agent — Autonomous Vendor & Tax Compliance Auditor

> **B2B Finance Operations Demo** · DeepSeek (`deepseek-chat`) function calling with automatic Gemini 2.5 Flash fallback + deterministic Indonesian tax & contract compliance tools + an enforced Human-in-the-Loop disbursement gate.

AuditFlow Agent is a light-mode enterprise operations dashboard and autonomous AI agent that audits vendor invoices for Indonesian B2B companies. For every invoice, the agent **decomposes** the audit into a plan, **calls three deterministic tools** in sequence (contract/duplicate verification, PPh 23 tax calculation, and approval staging), reasons over the real tool outputs, and then **halts at a Human-in-the-Loop (HITL) compliance gate**. No money can be released without an explicit human decision from a finance reviewer.

Everything runs locally with zero external infrastructure: **Next.js 16 (App Router)** + **SQLite via Prisma** + **DeepSeek (`deepseek-chat`) through the official `openai` SDK** as the primary LLM provider, with **Google Gemini (`gemini-2.5-flash`) via `@google/genai`** as an automatic fallback. All companies, NPWP numbers, bank accounts and invoices are **100% synthetic**.

---

## 1. Project Header

| | |
|---|---|
| **Project** | AuditFlow Agent — Autonomous Vendor & Tax Compliance Auditor |
| **Category** | Agentic AI for B2B Finance / Procure-to-Pay Compliance |
| **Stack** | Next.js 16 (App Router, TypeScript, Tailwind CSS v4) · Prisma + SQLite · DeepSeek `deepseek-chat` via `openai` SDK (primary) · Gemini 2.5 Flash via `@google/genai` (fallback) · Zod |
| **Demo Mode** | Zero-login, instant access · pre-filled reviewer badge **Rina Wijaya — Finance Controller** · 1-click **Reset Demo Data** |
| **Repository** | `https://github.com/frfn02-netizen/auditflow-agent.git` |

---

## 2. Key Features

### 🧠 Task Decomposition
- **Primary provider — DeepSeek (`deepseek-chat`)**: the orchestrator configures the official `openai` SDK with `baseURL: "https://api.deepseek.com"` and a key from `DEEPSEEK_API_KEY` (or the `OPENAI_API_KEY` alias). It sends a strict system instruction plus OpenAI-compatible `tools` (`type: "function"`) mapped 1:1 to the three deterministic tools.
- **Automatic fallback — Gemini (`gemini-2.5-flash`)**: if DeepSeek is unconfigured or fails before the HITL gate (auth/quota/credit/network/model errors) and `GEMINI_API_KEY` is provided, partial DeepSeek logs and side effects are cleared, the invoice is reset to `AUDITING`, and the audit automatically restarts on Gemini using native `functionDeclarations`.
- Both providers run the same bounded **multi-turn tool-calling loop (max 6 turns)**: they decide which tool to call next, feed structured `role: "tool"` / `functionResponse` results back into the conversation, and reason about each result before continuing. The loop **strictly terminates** once `stageDisbursementForApproval` sets the invoice to `AWAITING_HUMAN_APPROVAL`.
- Every model thought, tool call, tool output and human decision is persisted to `AgentExecutionLog` with an accurate `stepOrder`, `durationMs` and **`provider` metadata (`deepseek` or `gemini`)**, and streamed live into the **Execution Trace** timeline with a provider chip on every LLM step.

### 🛠 Tool Calling (Deterministic, Grounded, Auditable)
The LLM **never computes money, tax rates, or fraud verdicts on its own**. It can only orchestrate three server-side deterministic tools implemented in `src/lib/agent/tools.ts`:

| # | Tool | What it does deterministically |
|---|---|---|
| 1 | `verifyContractAndDuplicate(invoiceId)` | Queries Prisma for any *earlier* invoice with the same `invoiceNumber` (double-billing fraud), checks contract expiry, and checks `grossAmount <= contract.maxBudget`. Returns checks, anomaly flags and risk level. |
| 2 | `calculateTaxCompliance(invoiceId)` | Validates vendor NPWP (`00.000.000.0-000.000`). Applies Indonesian **PPh 23**: **2%** with a valid NPWP, **4% penalty rate** (100% higher) when NPWP is missing/invalid. Computes and persists `taxDeducted` and `netPayout = grossAmount - taxDeducted`. |
| 3 | `stageDisbursementForApproval(invoiceId, riskLevel, anomalyFlags, aiSummary)` | Creates/updates the `DisbursementApproval` record, sets `Invoice.status = "AWAITING_HUMAN_APPROVAL"`, escalates risk if any HIGH flag exists, and **strictly halts autonomous execution**. |

> Safety by construction: the agent has **no disbursement tool**. Even if the model wanted to pay an invoice, it structurally cannot — it can only stage an approval request.

### 🛑 Human-in-the-Loop (HITL) Gate
- Every audit terminates at `AWAITING_HUMAN_APPROVAL`. The dashboard surfaces a prominent **Human-in-the-Loop Compliance Gate** card with:
  - anomaly badges (red HIGH / amber MEDIUM) and the AI audit summary,
  - exact tax breakdown (gross → PPh 23 withholding → net payout),
  - optional **Override / Audit Notes**,
  - **Authorize & Execute Disbursement** and **Reject Invoice** actions.
- **Authorize** calls `POST /api/approvals/[invoiceId]/decide`, which logs a `HITL_GATE` entry and an `EXECUTION` entry, invokes the simulated payment-gateway webhook `triggerDisbursementWebhook`, generates a deterministic receipt ID (`DISB-ID-<timestamp>`), and marks the invoice `DISBURSED`.
- **Reject** marks the invoice `REJECTED` and sends **no** payment instruction.

### 📊 Operational Finance Dashboard
- **Top KPI strip:** Total Staged Payout (IDR), Pending Audits, Awaiting Human Approval, Disbursed Verified.
- **Left column (45%):** invoice queue with vendor, contract #, gross amount (`Rp`), tax rate (`2%` / `4%`), net payout and status; HITL gate / receipt card.
- **Right column (55%):** live agent execution trace with step badges (`REASONING`, `TOOL_CALL`, `TOOL_RESULT`, `HITL_GATE`, `EXECUTION`), tool chips, **provider chips (`DeepSeek` / `Gemini`)**, latency in ms, human-readable explanations and collapsible JSON input/output payloads.
- **Pipeline strip:** 4-step visual showing Verify → PPh 23 tax → Stage → HITL gate progress.

### 🧪 Demo, Reliability & Credit Protection
- **4 synthetic Indonesian B2B cases** covering clean match, over-budget anomaly, missing-NPWP tax penalty and duplicate-invoice fraud.
- **1-click Reset Demo Data** (`POST /api/demo/reset`) re-runs the deterministic seeder; the same function powers `npx tsx prisma/seed.ts`.
- **API abuse & credit protection:** the audit endpoint is rate limited in-memory to **15 audit runs per IP per hour** (`429 RATE_LIMITED` with `Retry-After` / `X-RateLimit-*` headers) and blocks **concurrent duplicate triggers** on an invoice already `AUDITING` via a per-invoice lock plus an atomic DB status claim (`409 AUDIT_IN_PROGRESS`).
- **Actionable error handling:** missing API keys, invalid keys, quota/credit exhaustion, rate limits, network failures and stray model behavior are classified per provider, logged into the trace as a diagnostic `REASONING` step, reverted to `PENDING` and surfaced in the UI with a "Next step" hint. A failed DeepSeek run automatically falls back to Gemini when `GEMINI_API_KEY` is configured.
- **Strict validation:** Zod validates every tool input, the HITL decision payload, and agent-supplied anomaly flags; malformed flags are normalized and deduplicated.

---

## 3. Tech Stack

| Layer | Technology | Version |
|---|---|---|
| Framework | [Next.js](https://nextjs.org) (App Router, Turbopack) | 16.5.1 |
| UI runtime | React / React DOM | 19.3.1 |
| Language | TypeScript | ^5 |
| Styling | Tailwind CSS (+ `@tailwindcss/turbopack`) | 4.3.3 |
| Primary LLM | **DeepSeek `deepseek-chat`** via the official [`openai`](https://www.npmjs.com/package/openai) SDK (`baseURL: https://api.deepseek.com`, OpenAI-compatible function calling) | `openai` ^7.74.1 |
| Fallback LLM | [`@google/genai`](https://www.npmjs.com/package/@google/genai) — Gemini `gemini-2.5-flash`, native function calling | ^3.9.0 |
| ORM / DB | Prisma + `@prisma/client` with SQLite (`file:./dev.db`) | ^6.19.3 (Prisma CLI also ^6.19.3) |
| Validation | Zod | ^4.6.7 |
| Icons | lucide-react | ^1.91.0 |
| Seed runner | tsx | ^4.23.16 |
| Linting | ESLint + `eslint-config-next` | 10.x / 16.5.1 |

---

## 4. System Prerequisites

- **Node.js ≥ 20.9** (developed and verified on Node 26.x; Node 22/24 LTS also supported)
- **npm ≥ 10** (ships with Node.js) — no pnpm/yarn required
- **DeepSeek API key** (`DEEPSEEK_API_KEY`, or `OPENAI_API_KEY` as accepted alias) for the primary `deepseek-chat` provider — <https://platform.deepseek.com/api_keys>
- **Google AI Studio API key** (`GEMINI_API_KEY`) is **optional**; when present it is used automatically as a fallback if DeepSeek is unset or fails — <https://aistudio.google.com/apikey>
- **Internet access** from the server to `api.deepseek.com` (DeepSeek) and/or `generativelanguage.googleapis.com` (Gemini fallback) during audits
- Git (to clone the repository)
- No database server, Docker, or external queue is required — SQLite is embedded.

---

## 5. Environment Variables

Copy `.env.example` to `.env` and fill in the values:

| Variable | Required | Example | Description |
|---|---|---|---|
| `DATABASE_URL` | ✅ Yes | `file:./dev.db` | SQLite connection string. Resolved relative to `prisma/schema.prisma`, so `file:./dev.db` creates `prisma/dev.db`. |
| `DEEPSEEK_API_KEY` | ✅ Primary (or use alias/Gemini) | `sk-...` | DeepSeek API key for the primary provider (`deepseek-chat`, `baseURL: https://api.deepseek.com`). Read first by the orchestrator. |
| `OPENAI_API_KEY` | Optional alias | `sk-...` | Accepted by the DeepSeek client only when `DEEPSEEK_API_KEY` is empty. It is used with the fixed DeepSeek `baseURL` (`https://api.deepseek.com`), not OpenAI. |
| `GEMINI_API_KEY` | Optional fallback | `AIza...` | Google Gemini API key (`@google/genai`, model `gemini-2.5-flash`). Used automatically when DeepSeek is unset or fails before the HITL gate (auth/quota/credit/network/model errors). |

At least one of `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, or `GEMINI_API_KEY` must be configured for audits. Without any key the app still loads and the queue/reset/trace UI work; clicking **Run Autonomous Audit** returns a clear `MISSING_API_KEY` message with setup instructions. If DeepSeek fails and `GEMINI_API_KEY` is not set, the provider-specific error (e.g. `INVALID_API_KEY`, `DEEPSEEK_RATE_LIMITED`, `DEEPSEEK_NETWORK_ERROR`) is returned with a concrete next step.

```bash
cp .env.example .env
# then edit .env:
# DATABASE_URL="file:./dev.db"
# DEEPSEEK_API_KEY="your-deepseek-key"     # primary
# GEMINI_API_KEY="your-google-ai-studio-key"  # optional fallback
```

`.env` is git-ignored; `.env.example` is committed. If you change `.env`, restart the dev/prod server so Next.js reloads the environment.

---

## 6. Getting Started

```bash
# 1) Clone and enter the repository
git clone https://github.com/frfn02-netizen/auditflow-agent.git
cd auditflow-agent

# 2) Install dependencies (runs `prisma generate` via postinstall)
npm install

# 3) Configure environment variables
cp .env.example .env
#    -> edit .env and set DEEPSEEK_API_KEY="..." (optional fallback: GEMINI_API_KEY="...")
#       DATABASE_URL can stay "file:./dev.db"

# 4) Create/update the SQLite database from prisma/schema.prisma
npx prisma db push

# 5) Seed the deterministic synthetic Indonesian B2B dataset (4 cases)
npx tsx prisma/seed.ts

# 6) Run the app (development)
npm run dev
# open http://localhost:3000

# Production build (verified with zero TypeScript/build errors)
npm run build
npm run start
```

**Helpful scripts** (`package.json`):

| Script | Purpose |
|---|---|
| `npm run dev` | Start Next.js dev server at `http://localhost:3000` |
| `npm run build` / `npm run start` | Production build / serve |
| `npm run lint` | ESLint (flat config, `eslint-config-next`) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run db:push` | `prisma db push` — sync schema (including `AgentExecutionLog.provider`) to `prisma/dev.db` |
| `npm run db:seed` | `tsx prisma/seed.ts` — reset + seed the synthetic dataset |
| `npm run db:reset` | Force-reset the schema and re-seed |

---

## 7. Usage Example

Open <http://localhost:3000>. The queue shows four `PENDING` synthetic cases; **INV-2026-001** is auto-selected. Each walkthrough below ends at the HITL gate, where you (as **Rina Wijaya — Finance Controller**) decide the outcome. Use **Reset Demo Data** in the top bar between scenarios to start clean.

### Case 1 — `INV-2026-001` · Clean Match (LOW risk)
- **Vendor:** PT Nusantara Cloud Solusi · NPWP `01.234.567.8-901.000` · **Contract:** `CTR-2026-01` (IT Consulting, ceiling `Rp 25.000.000`)
- **Invoice:** `Rp 15.000.000` for cloud infrastructure security & compliance audit.
1. Click **Run Autonomous Audit** on `INV-2026-001`. The trace streams live as **DeepSeek `deepseek-chat`** calls (each step tagged with its provider; if DeepSeek is unavailable and `GEMINI_API_KEY` is set, Gemini takes over automatically):
   - `verifyContractAndDuplicate` → no earlier duplicate number, contract active, `Rp 15.000.000 ≤ Rp 25.000.000` → **no flags**.
   - `calculateTaxCompliance` → valid NPWP → **PPh 23 2% = `Rp 300.000`**, net payout **`Rp 14.700.000`**.
   - `stageDisbursementForApproval` → `riskLevel: "LOW"`, `anomalyFlags: []` → invoice becomes `AWAITING_HUMAN_APPROVAL`.
   - Final reasoning: HITL gate armed, autonomous execution halted.
2. The **Human-in-the-Loop Compliance Gate** card appears with *No anomalies detected*, tax breakdown and AI summary.
3. Optionally add an override note (e.g. *"PO verified with Procurement"*) and click **Authorize & Execute Disbursement**.
4. A `HITL_GATE` step and an `EXECUTION` step (`triggerDisbursementWebhook`) are appended to the trace; a receipt ID like **`DISB-ID-1797303…`** is issued; invoice status becomes **DISBURSED**; KPIs update.

### Case 2 — `INV-2026-002` · Over-Budget Anomaly (HIGH risk)
- **Vendor:** CV Logistik Prima Jaya · **Contract:** `CTR-2026-02` (Logistics, ceiling `Rp 10.000.000`)
- **Invoice:** `Rp 12.500.000` → exceeds the contract ceiling by **`Rp 2.500.000`**.
1. Click **Run Autonomous Audit**. `verifyContractAndDuplicate` returns flag **`OVER_BUDGET` (HIGH)**; the gate card shows a red anomaly badge: gross `Rp 12.500.000` vs ceiling `Rp 10.000.000`.
2. `calculateTaxCompliance` → valid NPWP → 2% = `Rp 250.000`, net payout **`Rp 12.250.000`**.
3. Gate risk: **HIGH**. Try **Reject Invoice** with a note (e.g. *"Exceeds CTR-2026-02 ceiling; require change order"*) → invoice becomes **REJECTED**, an `EXECUTION` step confirms no payment-gateway instruction was sent and `Rp 12.250.000` was withheld.

### Case 3 — `INV-2026-003` · Missing NPWP Tax Penalty (MEDIUM risk)
- **Vendor:** PT Kreasi Digital Mandiri · **NPWP: missing (`null`)** · **Contract:** `CTR-2026-03` (Marketing, ceiling `Rp 20.000.000`)
- **Invoice:** `Rp 8.000.000`.
1. Click **Run Autonomous Audit**. Contract checks pass (no duplicate, within ceiling).
2. `calculateTaxCompliance` detects the missing NPWP → flag **`MISSING_NPWP` (MEDIUM)** and applies the **4% penalty rate (double withholding)**: `Rp 8.000.000 × 4% = Rp 320.000` withheld, net payout **`Rp 7.680.000`** (instead of `Rp 160.000` / `Rp 7.840.000` at 2%).
3. Gate risk: **MEDIUM**, amber badge. You can **Authorize & Execute Disbursement** (e.g. note: *"Withhold 4% PPh 23; vendor to submit NPWP before next payout"*) or **Reject Invoice**.

### Case 4 — `INV-2026-004` · Duplicate Invoice Fraud (HIGH risk)
- **Vendor:** PT Nusantara Cloud Solusi · **Invoice number:** `INV-2026-001` (same as Case 1!) · **Amount:** `Rp 15.000.000`.
1. Click **Run Autonomous Audit**. `verifyContractAndDuplicate` finds the earlier invoice `inv_2026_001` with the same `invoiceNumber` → flag **`DUPLICATE_INVOICE` (HIGH)**: *possible double-billing fraud*.
2. `calculateTaxCompliance` → valid NPWP → 2% = `Rp 300.000`, net payout `Rp 14.700.000`.
3. Gate risk: **HIGH** (red). Recommended action: **Reject Invoice** (note: *"Duplicate of INV-2026-001 — escalate to fraud review"*).

### Resetting & Replaying
Click **Reset Demo Data** in the top bar (or `curl -X POST http://localhost:3000/api/demo/reset`). All logs, approvals and decisions are wiped and the four cases return to `PENDING`.

> **If a provider is unavailable:** the audit response and UI banner show the classified error code (`MISSING_API_KEY`, `INVALID_API_KEY`, `DEEPSEEK_RATE_LIMITED`, `DEEPSEEK_MODEL_UNAVAILABLE`, `DEEPSEEK_NETWORK_ERROR`, `GEMINI_RATE_LIMITED`, `GEMINI_NETWORK_ERROR`, …) plus a concrete next step, the diagnostic is appended to the trace, and the invoice safely returns to `PENDING`. Nothing is ever staged or paid on failure. If DeepSeek fails and `GEMINI_API_KEY` is configured, Gemini is attempted automatically after clearing the partial DeepSeek run; the failure reason is recorded as the fallback preamble in the trace.

### API Reference

| Method & Path | Purpose |
|---|---|
| `GET /api/invoices` | List all invoices with vendor, contract, ordered execution logs (including `provider` metadata) and approval gate. |
| `POST /api/agent/audit/[invoiceId]` | Rate-limited to **15 runs/IP/hour** (`429 RATE_LIMITED`, `Retry-After`) and protected against concurrent runs (`409 AUDIT_IN_PROGRESS` when locked or already `AUDITING`). Clears previous logs/approval, resets tax fields, marks `AUDITING`, and runs DeepSeek `deepseek-chat` with automatic Gemini `gemini-2.5-flash` fallback. Returns `{ success, invoiceId, turns, staged, provider, model, fallbackUsed, invoice }` or `{ error, code, hint }`. Finalized invoices (`DISBURSED`/`REJECTED`) return `409`. |
| `POST /api/approvals/[invoiceId]/decide` | HITL decision: body `{ "decision": "APPROVED" \| "REJECTED", "reviewerName": string, "overrideNotes"?: string }`. Logs `HITL_GATE` + `EXECUTION`; on `APPROVED` calls `triggerDisbursementWebhook` (receipt `DISB-ID-<timestamp>`) and sets `DISBURSED`. |
| `POST /api/demo/reset` | Re-runs the deterministic synthetic seeder; returns fresh invoices. |

<details>
<summary><strong>Project structure</strong></summary>

```text
prisma/
  schema.prisma              # Vendor, Contract, Invoice, AgentExecutionLog (with provider), DisbursementApproval
  seed.ts                    # CLI seeder (npx tsx prisma/seed.ts)
src/
  app/
    layout.tsx, globals.css, page.tsx   # Operations dashboard (client)
    api/
      invoices/route.ts                 # GET /api/invoices
      agent/audit/[invoiceId]/route.ts  # POST autonomous audit (rate limit + concurrency guard)
      approvals/[invoiceId]/decide/route.ts  # POST HITL decision
      demo/reset/route.ts               # POST demo reset
  components/
    Badges.tsx                 # Status / risk / phase / anomaly badges
    KpiStrip.tsx               # Top KPI strip
    InvoiceQueue.tsx           # Invoice queue + run buttons
    ApprovalGate.tsx           # HITL compliance gate + receipt / rejection cards
    ExecutionTrace.tsx         # Live trace timeline + provider chips + pipeline strip + JSON payload viewer
  lib/
    agent/
      tools.ts                 # 3 deterministic tools + Zod schemas + dispatcher
      orchestrator.ts          # DeepSeek (openai SDK) primary + Gemini fallback loop + error mapping
      guard.ts                 # In-memory per-IP rate limiter (15/hour) + per-invoice in-flight lock
      payments.ts              # Simulated payment-gateway webhook + receipt IDs
    invoices.ts                # Prisma include + DTO serializers
    seed.ts                    # Reusable deterministic seeder (CLI + API)
    prisma.ts                  # PrismaClient singleton
    format.ts, types.ts        # Formatting helpers + shared DTO types
```
</details>

---

## 8. Demo Credentials & Access

- **No login wall.** The dashboard opens directly at `/` so judges and reviewers can test immediately.
- **Pre-filled reviewer identity:** every HITL decision is recorded under the demo badge **Rina Wijaya — Finance Controller** (no password, no credential setup). The decision endpoint still requires a `reviewerName` field, which the UI supplies automatically.
- **Synthetic dataset** (100% fictional; no real companies, people, NPWP numbers, bank accounts or funds):

| Invoice | Vendor (synthetic) | NPWP | Contract (ceiling) | Gross | Expected agent findings | Expected tax | Net payout | Risk |
|---|---|---|---|---|---|---|---|---|
| `INV-2026-001` | PT Nusantara Cloud Solusi | `01.234.567.8-901.000` | `CTR-2026-01` · IT Consulting · `Rp 25.000.000` | `Rp 15.000.000` | Clean match — no anomalies | 2% → `Rp 300.000` | `Rp 14.700.000` | LOW |
| `INV-2026-002` | CV Logistik Prima Jaya | `02.345.678.9-012.000` | `CTR-2026-02` · Logistics · `Rp 10.000.000` | `Rp 12.500.000` | `OVER_BUDGET` — exceeds ceiling by `Rp 2.500.000` | 2% → `Rp 250.000` | `Rp 12.250.000` | HIGH |
| `INV-2026-003` | PT Kreasi Digital Mandiri | *missing* (`null`) | `CTR-2026-03` · Marketing · `Rp 20.000.000` | `Rp 8.000.000` | `MISSING_NPWP` — PPh 23 doubled to 4% | 4% → `Rp 320.000` | `Rp 7.680.000` | MEDIUM |
| `INV-2026-004` | PT Nusantara Cloud Solusi | `01.234.567.8-901.000` | `CTR-2026-01` · IT Consulting · `Rp 25.000.000` | `Rp 15.000.000` | `DUPLICATE_INVOICE` — reuses `INV-2026-001` | 2% → `Rp 300.000` | `Rp 14.700.000` | HIGH |

- **Bank details** (fictional): Bank Cakrawala Nusantara · Bank Samudra Prima · Bank Bintang Timur, with synthetic account numbers masked in the UI (`****7890`).
- **Reset:** top-bar **Reset Demo Data** button or `POST /api/demo/reset` restores the table above with zero logs and zero approvals.
- **Audit quota:** the public audit endpoint allows at most 15 audit runs per IP per hour and rejects duplicate concurrent runs for the same invoice; the limiter is in-memory and resets when the server restarts.
- **Payments:** simulated only. `triggerDisbursementWebhook` never calls a real bank; receipt IDs follow `DISB-ID-<epoch-ms>`.

---

## 9. License & Acknowledgments

### License
Released under the **MIT License** — see the [LICENSE](./LICENSE) file for the full text.

### Acknowledgments
- **DeepSeek (`deepseek-chat`)** via the official `openai` SDK with OpenAI-compatible function calling, powering the primary task decomposition and tool-calling loop.
- **Google Gemini / `@google/genai`** for native function calling (`gemini-2.5-flash`), used as the automatic fallback provider.
- **Next.js, React, Tailwind CSS, Prisma, Zod, lucide-react** and the open-source community for the tooling that makes this demo possible.
- **Indonesian tax reference:** PPh 23 withholding on services (2% with a valid NPWP; 4% — 100% higher — when the vendor has no NPWP / invalid NPWP), as commonly applied in Indonesian B2B vendor payments. This demo is a technical showcase and **not tax advice**.

### Declaration of AI Development Tools Used
This project was built with the assistance of AI-powered development tools, declared here for competition transparency:
- **AI coding agent:** OpenCode (CLI agent harness) with **DeepSeek V4 Flash** (`tokenai/deepseek-v4-flash`) used for scaffolding, implementation, refactoring and verification.
- **Runtime AI models:** **DeepSeek `deepseek-chat`** (primary, via the `openai` SDK) and **Google Gemini 2.5 Flash** (automatic fallback, via `@google/genai`), used by the application's own autonomous orchestrator for task decomposition and function calling.
- All code, synthetic data, README content and tests were reviewed and verified by the author; the build (`npm run build`), Prisma schema push, deterministic seeder, tool/HITL flows and API routes were exercised locally before submission.
