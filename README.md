# CodingBat Solver

An automated solver for [CodingBat](https://codingbat.com) Java problems using Claude AI and Playwright.

The script logs into your CodingBat account, scrapes each problem's description and test cases, sends them to Claude to generate a solution, submits it, and retries up to 3 times if any tests fail.

## Prerequisites

- [Node.js](https://nodejs.org/) (v18+)
- A [CodingBat](https://codingbat.com) account
- An [OpenRouter](https://openrouter.ai/) API key

## Setup

1. Clone the repo:
   ```bash
   git clone https://github.com/20million/codingbat-solver.git
   cd codingbat-solver
   ```

2. Install dependencies:
   ```bash
   npm install
   npx playwright install chromium
   ```

3. Create a `.env` file from the example:
   ```bash
   cp .env.example .env
   ```

4. Fill in your credentials in `.env`:
   ```
   CODINGBAT_EMAIL=your@email.com
   CODINGBAT_PASSWORD=yourpassword
   ANTHROPIC_API_KEY=your-openrouter-api-key
   ```

## Usage

Solve all Java problems:
```bash
npm run solve
```

Solve specific categories:
```bash
node solve.mjs Warmup-1 String-1
```

Watch the browser while it runs (non-headless mode):
```bash
npm run solve:visible
```

## How It Works

1. Launches a Chromium browser and logs into CodingBat
2. Discovers all Java problem categories (or filters to ones you specify)
3. For each problem:
   - Extracts the description, method signature, and test cases from the page
   - Skips problems already marked as solved
   - Sends the problem to Claude (via OpenRouter) to generate a solution
   - Pastes the solution into the code editor and clicks "Go"
   - If tests fail, sends the errors back to Claude for a retry (up to 3 attempts)
4. Prints a summary and saves results to `results/run.json`
