# CodingBat Solver

An automated solver for [CodingBat](https://codingbat.com) Java programming problems using **AI-powered code generation** and **browser automation**.

## What This Project Does

[CodingBat](https://codingbat.com) is a popular platform with hundreds of Java programming exercises. Each exercise gives you a method signature, a description, and a set of test cases — you write the method body and submit it for instant feedback.

This project automates the entire process: it logs into CodingBat, reads each problem, asks an AI to write the solution, submits it, and retries with error feedback if any tests fail. It solves problems across all categories — from simple warmups to complex recursion and array manipulation.

## AI Integration: How It Works

### Which AI?

This project uses **Claude** (by Anthropic), a large language model, accessed through the **[OpenRouter](https://openrouter.ai/)** API gateway. Specifically, it uses the `anthropic/claude-sonnet-4` model.

OpenRouter acts as a unified gateway to multiple AI providers — we use it here to access Claude's API through a single, simple REST endpoint without needing the Anthropic SDK directly.

### How the AI Generates Solutions

The core AI interaction happens in the `generateSolution()` function in `solve.mjs`. Here's the approach:

1. **Problem context extraction** — The browser automation scrapes three pieces of information from each CodingBat page:
   - The **problem description** (what the method should do)
   - The **method signature** (e.g., `public boolean cigarParty(int cigars, boolean isWeekend)`)
   - The **test cases** (expected input/output pairs)

2. **Prompt engineering** — All three pieces are combined into a carefully structured prompt that tells Claude to return *only* the method body — no signature, no markdown formatting, no explanation. This is critical because the generated code is injected directly into CodingBat's code editor.

   Example prompt sent to Claude:
   ```
   Solve this CodingBat Java problem. Return ONLY the method body...

   Problem: Return true if the number of cigars is between 40 and 60 inclusive...
   Method signature: public boolean cigarParty(int cigars, boolean isWeekend) {
   Test cases:
   cigarParty(30, false) → false
   cigarParty(50, false) → true
   ...
   ```

3. **Self-correcting retry loop** — If the submitted solution fails any tests, the solver doesn't just retry blindly. It captures the *actual test output* (which tests passed, which failed, and what the wrong output was) and feeds it back to Claude in a follow-up prompt:
   ```
   Your previous solution:
   [the code that failed]

   Failed with these results:
   [the test output showing failures]

   Fix the solution.
   ```

   This gives Claude concrete error feedback to correct its approach. The solver retries up to **3 times** per problem.

### Why AI Helps Here

- **Scale** — CodingBat has hundreds of problems across 12+ categories. Solving them manually would take hours; the solver handles them in minutes.
- **Pattern recognition** — Claude excels at recognizing common programming patterns (string manipulation, array traversal, recursion) from natural language descriptions.
- **Self-correction** — The retry loop with error feedback mimics how a human programmer would debug: look at what failed, understand why, and fix it. This is more effective than simply re-generating from scratch.

## Browser Automation: How It Works

The project uses **[Playwright](https://playwright.dev/)** to automate a Chromium browser. Playwright is a Node.js library for controlling web browsers programmatically.

The automation flow:

1. **Login** — Navigates to codingbat.com, fills in email/password fields, and submits the login form. Verifies success by checking that the login form disappears.

2. **Discovery** — Navigates to the Java section (`/java`) and collects all category links (e.g., Warmup-1, String-2, Array-1). Then within each category, collects all problem links.

3. **Problem solving** — For each problem page:
   - Reads the Ace code editor content (CodingBat uses the [Ace editor](https://ace.c9.io/))
   - Scrapes the description and test cases from the DOM
   - Checks if the problem is already marked "all correct" (skips if so)
   - After getting AI-generated code, injects it into the Ace editor via JavaScript
   - Clicks the "Go" button and waits for results
   - Parses the results table to determine pass/fail

4. **Results** — Tracks solved/skipped/failed counts and saves a JSON summary to `results/run.json`.

## End-to-End Flow

```
┌─────────────────────────────────────────────────────────┐
│                     solve.mjs                           │
│                                                         │
│  1. Launch Chromium (Playwright)                        │
│  2. Login to CodingBat                                  │
│  3. For each category:                                  │
│     4. For each problem:                                │
│        ┌──────────────────────────────────────────┐     │
│        │ Scrape: description, signature, tests    │     │
│        │              │                           │     │
│        │              ▼                           │     │
│        │ Send to Claude AI (via OpenRouter API)   │     │
│        │              │                           │     │
│        │              ▼                           │     │
│        │ Inject code into Ace editor → Click "Go" │     │
│        │              │                           │     │
│        │              ▼                           │     │
│        │     ┌── All tests pass? ──┐              │     │
│        │     │ YES              NO │              │     │
│        │     ▼                  ▼  │              │     │
│        │  ✓ Done    Retry with error feedback     │     │
│        │            (up to 3 attempts)            │     │
│        └──────────────────────────────────────────┘     │
│  5. Print summary + save results/run.json               │
└─────────────────────────────────────────────────────────┘
```

## Prerequisites

- [Node.js](https://nodejs.org/) v18 or later
- A [CodingBat](https://codingbat.com) account (free)
- An [OpenRouter](https://openrouter.ai/) API key (provides access to Claude AI)

## Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/20million/codingbat-solver.git
   cd codingbat-solver
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Install the Playwright browser (Chromium):**
   ```bash
   npx playwright install chromium
   ```

4. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Edit `.env` with your credentials:
   ```
   CODINGBAT_EMAIL=your@email.com
   CODINGBAT_PASSWORD=yourpassword
   OPENROUTER_API_KEY=sk-or-v1-...
   ```

## Usage

**Solve all Java problems:**
```bash
npm run solve
```

**Solve specific categories only:**
```bash
node solve.mjs Warmup-1 String-1
```
Category names are case-insensitive partial matches (e.g., `warmup` matches `Warmup-1` and `Warmup-2`).

**Watch the browser (recommended for demos):**
```bash
npm run solve:visible
```
Opens a visible Chromium window so you can watch the solver navigate, type code, and submit in real time.

## Demo Walkthrough

For a live presentation:

1. **Show CodingBat** — Open [codingbat.com/java](https://codingbat.com/java) and briefly show a sample problem to establish what the solver is automating.

2. **Walk through the code** — Highlight these sections in `solve.mjs`:
   - `generateSolution()` — the AI prompt and retry logic
   - `solveProblem()` — the browser automation and result checking
   - `main()` — the orchestration loop

3. **Run on one category in visible mode:**
   ```bash
   HEADLESS=false node solve.mjs Warmup-1
   ```
   Watch the browser solve problems in real time.

4. **Show results** — Open `results/run.json` to show the summary.

## Project Structure

```
codingbat-solver/
  .env.example      # Template for environment variables
  .gitignore         # Ignores node_modules, .env, results, .claude
  package.json       # Project metadata and npm scripts
  solve.mjs          # Main application — all logic in one file
  results/           # Output directory (created on first run)
    run.json         # Results from the most recent run
```

## Technologies

| Technology | Role |
|---|---|
| **Node.js** | Runtime environment (JavaScript) |
| **Playwright** | Browser automation — login, scraping, form submission |
| **Claude AI** (Anthropic) | Large language model that generates Java solutions |
| **OpenRouter** | API gateway to access Claude without a direct Anthropic account |
| **dotenv** | Loads credentials from `.env` file |
| **Ace Editor API** | CodingBat's code editor — we read/write code through its JavaScript API |

## Limitations

- Only supports CodingBat **Java** problems (not Python).
- Some complex problems (e.g., `Recursion-2`, `Array-3`) may not solve within 3 attempts.
- Requires a stable internet connection for both CodingBat and the OpenRouter API.
- Rate limits on OpenRouter may slow down large batch runs.
- The 3-second wait after clicking "Go" is a fixed delay; slow connections may need more time.
