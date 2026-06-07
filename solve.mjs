/**
 * CodingBat Solver
 *
 * Automates solving CodingBat Java problems using Claude AI and Playwright.
 *
 * Flow:
 *   1. Launch browser and log into CodingBat
 *   2. Discover all Java problem categories (or filter by CLI args)
 *   3. For each problem: scrape → generate AI solution → submit → retry if needed
 *   4. Print summary and save results to results/run.json
 */

import 'dotenv/config'
import { chromium } from 'playwright'
import fs from 'fs'

// ── Configuration ──

const BASE = 'https://codingbat.com'
const MAX_RETRIES = 3                           // Max AI attempts per problem before giving up
const HEADLESS = process.env.HEADLESS !== 'false' // Default: headless; set HEADLESS=false to watch

// Optional CLI filter: `node solve.mjs Warmup-1 String-1` solves only those categories
const targetCategories = process.argv.slice(2)

// ── Logging ──

/**
 * Prints a timestamped log message to the console.
 * Timestamps use HH:MM:SS format for readability during live runs.
 */
function log(msg) {
    const ts = new Date().toISOString().slice(11, 19)
    console.log(`[${ts}] ${msg}`)
}

// ── AI Integration ──

/**
 * Sends a CodingBat problem to Claude (via OpenRouter) and returns the generated method body.
 *
 * The prompt is designed to return ONLY the code inside the method braces — no signature,
 * no markdown fences, no explanation. This makes it easy to inject into the existing editor.
 *
 * On retries, the previous failed attempt and its error output are included in the prompt
 * so Claude can self-correct based on the actual test failures.
 *
 * @param {string} problemDesc  - The problem description text from the page
 * @param {string} methodSignature - The Java method signature (e.g., "public int sum(int[] nums) {")
 * @param {string} testCases    - Expected test cases extracted from the page
 * @param {string|null} prevAttempt - Previous code attempt (null on first try)
 * @param {string|null} errors  - Error output from the previous attempt (null on first try)
 * @returns {string} The generated Java method body
 */
async function generateSolution(problemDesc, methodSignature, testCases, prevAttempt, errors) {
    // Build retry context: if this isn't the first attempt, include what went wrong
    const retryContext = prevAttempt
        ? `\n\nYour previous solution:\n\`\`\`java\n${prevAttempt}\n\`\`\`\n\nFailed with these results:\n${errors}\n\nFix the solution.`
        : ''

    const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            model: 'anthropic/claude-sonnet-4',
            max_tokens: 1024,
            messages: [{
                role: 'user',
                content: `Solve this CodingBat Java problem. Return ONLY the method body (the code inside the braces). Do NOT include the method signature or outer braces.

Problem: ${problemDesc}

Method signature: ${methodSignature}

Test cases:
${testCases}
${retryContext}

Return ONLY the implementation code that goes inside the method body. No explanation, no markdown fences, no method signature.`
            }]
        })
    })

    if (!resp.ok) {
        const text = await resp.text()
        throw new Error(`OpenRouter API error ${resp.status}: ${text}`)
    }

    const data = await resp.json()
    return data.choices[0].message.content.trim()
}

// ── Browser Automation ──

/**
 * Logs into CodingBat using credentials from environment variables.
 * Throws an error if login fails (e.g., wrong password).
 */
async function login(page) {
    log('Logging in...')
    await page.goto(BASE)
    await page.fill('input[name="uname"]', process.env.CODINGBAT_EMAIL)
    await page.fill('input[name="pw"]', process.env.CODINGBAT_PASSWORD)
    await page.click('input[type="submit"]')
    await page.waitForLoadState('networkidle')

    // Verify login succeeded — if the login form is still visible, credentials were wrong
    const loginForm = await page.$('input[name="uname"]')
    if (loginForm) {
        throw new Error('Login failed — check CODINGBAT_EMAIL and CODINGBAT_PASSWORD in .env')
    }
    log('Logged in successfully')
}

/**
 * Navigates to the Java section and returns all category links.
 * Each category (e.g., "Warmup-1", "String-2") contains multiple problems.
 *
 * @returns {Array<{name: string, url: string}>} List of category names and URLs
 */
async function getCategories(page) {
    await page.goto(`${BASE}/java`)
    const links = await page.$$eval('a[href^="/java/"]', els =>
        els.map(el => ({
            name: el.textContent.trim(),
            url: el.getAttribute('href')
        })).filter(l => l.name && l.url !== '/java')
    )
    return links
}

/**
 * Navigates to a category page and returns all problem links within it.
 *
 * @param {string} categoryUrl - Relative URL of the category (e.g., "/java/Warmup-1")
 * @returns {Array<{name: string, url: string}>} List of problem names and URLs
 */
async function getProblems(page, categoryUrl) {
    await page.goto(`${BASE}${categoryUrl}`)
    const links = await page.$$eval('a[href^="/prob/"]', els =>
        els.map(el => ({
            name: el.textContent.trim(),
            url: el.getAttribute('href')
        }))
    )
    return links
}

/**
 * Attempts to solve a single CodingBat problem.
 *
 * Steps:
 *   1. Navigate to the problem page and extract description, signature, and test cases
 *   2. Skip if already solved
 *   3. Generate a solution via Claude AI
 *   4. Inject the code into the Ace editor and submit
 *   5. Check test results — if any fail, retry with error feedback (up to MAX_RETRIES)
 *
 * @param {string} problemUrl - Relative URL of the problem (e.g., "/prob/p123456")
 * @returns {{status: string, name: string, attempts?: number, errors?: string}}
 */
async function solveProblem(page, problemUrl) {
    await page.goto(`${BASE}${problemUrl}`)
    await page.waitForLoadState('networkidle')

    // ── Step 1: Extract problem information from the page ──

    // Problem description (the text explaining what the method should do)
    const problemDesc = await page.$eval('div.minh', el => el.textContent.trim()).catch(() => '')

    // Current editor content — contains the method signature and empty body
    // CodingBat uses the Ace code editor, so we read from its API
    const editorContent = await page.evaluate(() => {
        // eslint-disable-next-line no-undef
        return ace.edit('ace_div').getValue()
    })

    // Test cases table — shows expected inputs and outputs
    const testCases = await page.$$eval('table.board td:first-child', els =>
        els.map(el => el.textContent.trim()).join('\n')
    ).catch(() => '')

    // ── Step 2: Check if this problem is already solved ──

    const alreadySolved = await page.evaluate(() => {
        const status = document.querySelector('div.cmsg')
        return status && status.textContent.includes('all correct')
    })

    if (alreadySolved) {
        return { status: 'already-solved', name: problemUrl }
    }

    // ── Step 3: Extract the method signature ──
    // The editor starts with something like "public int sum(int[] nums) {\n  \n}"
    // We split on '{' to get just the signature part
    const methodSig = editorContent.split('{')[0].trim() + ' {'

    let lastCode = null
    let lastErrors = null

    // ── Step 4: Attempt loop — generate, submit, check, retry ──

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        log(`  Attempt ${attempt}/${MAX_RETRIES}`)

        // Ask Claude to generate the method body
        const bodyCode = await generateSolution(
            problemDesc,
            methodSig,
            testCases,
            lastCode,     // null on first attempt
            lastErrors    // null on first attempt
        )

        // Reconstruct the full method: original signature + AI-generated body
        const fullCode = editorContent.split('{')[0] + '{\n' + bodyCode + '\n}'

        // Inject the solution into the Ace editor
        await page.evaluate((code) => {
            // eslint-disable-next-line no-undef
            const editor = ace.edit('ace_div')
            editor.setValue(code, -1)  // -1 moves cursor to start
        }, fullCode)

        // Find and click the "Go" submit button
        const goBtn = await page.$('input[value="Go"]') || await page.$('button:has-text("Go")') || await page.$('#go')
        if (!goBtn) {
            const buttons = await page.$$eval('button, input[type="button"], input[type="submit"]', els => els.map(e => ({ tag: e.tagName, id: e.id, value: e.value, text: e.textContent, type: e.type })))
            log('  Available buttons: ' + JSON.stringify(buttons))
            throw new Error('Could not find Go button')
        }
        await goBtn.click()

        // Wait for CodingBat to evaluate the submission
        await page.waitForTimeout(3000)

        // ── Step 5: Check test results ──

        const results = await page.evaluate(() => {
            const rows = document.querySelectorAll('table.board tr')
            const lines = []
            let allPass = true
            for (const row of rows) {
                const cells = row.querySelectorAll('td')
                if (cells.length >= 2) {
                    const text = row.textContent.trim()
                    lines.push(text)
                    // Red background or warning class indicates a failed test
                    if (row.querySelector('td[bgcolor="red"]') || row.querySelector('.wng')) {
                        allPass = false
                    }
                }
            }
            // CodingBat shows "all correct" when every test passes
            const status = document.querySelector('div.cmsg')
            if (status && status.textContent.includes('all correct')) {
                allPass = true
            }
            return { allPass, lines: lines.join('\n') }
        })

        if (results.allPass) {
            return { status: 'solved', name: problemUrl, attempts: attempt }
        }

        // Save the failed attempt for the retry prompt
        lastCode = fullCode
        lastErrors = results.lines
        log(`  Failed — ${results.lines.split('\n').length} test results`)
    }

    // All retries exhausted
    return { status: 'failed', name: problemUrl, errors: lastErrors }
}

// ── Main Entry Point ──

async function main() {
    // Validate required environment variables
    if (!process.env.CODINGBAT_EMAIL || !process.env.CODINGBAT_PASSWORD) {
        console.error('Set CODINGBAT_EMAIL and CODINGBAT_PASSWORD in .env')
        process.exit(1)
    }
    if (!process.env.OPENROUTER_API_KEY) {
        console.error('Set OPENROUTER_API_KEY in .env')
        process.exit(1)
    }

    // Launch browser — headless for batch runs, visible for demos
    const browser = await chromium.launch({ headless: HEADLESS })
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
        await login(page)

        // Discover all Java problem categories
        let categories = await getCategories(page)

        // If CLI args provided, filter to only matching categories
        if (targetCategories.length > 0) {
            categories = categories.filter(c =>
                targetCategories.some(t => c.name.toLowerCase().includes(t.toLowerCase()))
            )
        }

        log(`Found ${categories.length} categories: ${categories.map(c => c.name).join(', ')}`)

        // Track results across all categories
        const results = { solved: 0, alreadySolved: 0, failed: 0, errors: [] }

        // Process each category and its problems sequentially
        for (const category of categories) {
            log(`\n── ${category.name} ──`)
            const problems = await getProblems(page, category.url)
            log(`  ${problems.length} problems`)

            for (const problem of problems) {
                log(`  ${problem.name}...`)
                const result = await solveProblem(page, problem.url)

                if (result.status === 'solved') {
                    log(`  ✓ Solved in ${result.attempts} attempt(s)`)
                    results.solved++
                } else if (result.status === 'already-solved') {
                    log(`  ✓ Already solved`)
                    results.alreadySolved++
                } else {
                    log(`  ✗ Failed after ${MAX_RETRIES} attempts`)
                    results.failed++
                    results.errors.push({ problem: problem.name, url: problem.url })
                }
            }
        }

        // ── Print summary ──

        log('\n── Summary ──')
        log(`Solved: ${results.solved}`)
        log(`Already solved: ${results.alreadySolved}`)
        log(`Failed: ${results.failed}`)
        if (results.errors.length > 0) {
            log(`Failed problems:`)
            results.errors.forEach(e => log(`  - ${e.problem} (${BASE}${e.url})`))
        }

        // Save results to disk for later review
        fs.mkdirSync('results', { recursive: true })
        fs.writeFileSync('results/run.json', JSON.stringify(results, null, 2))

    } finally {
        await browser.close()
    }
}

main().catch(err => {
    console.error(err)
    process.exit(1)
})
