import 'dotenv/config'
import { chromium } from 'playwright'
import fs from 'fs'

const BASE = 'https://codingbat.com'
const MAX_RETRIES = 3
const HEADLESS = process.env.HEADLESS !== 'false'

// Optional: solve only specific categories via CLI args
// Usage: node solve.mjs Warmup-1 String-1
const targetCategories = process.argv.slice(2)

// ── Logging ──

function log(msg) {
    const ts = new Date().toISOString().slice(11, 19)
    console.log(`[${ts}] ${msg}`)
}

// ── Claude: generate a solution ──

async function generateSolution(problemDesc, methodSignature, testCases, prevAttempt, errors) {
    const retryContext = prevAttempt
        ? `\n\nYour previous solution:\n\`\`\`java\n${prevAttempt}\n\`\`\`\n\nFailed with these results:\n${errors}\n\nFix the solution.`
        : ''

    const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${process.env.ANTHROPIC_API_KEY}`,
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

// ── Browser helpers ──

async function login(page) {
    log('Logging in...')
    await page.goto(BASE)
    await page.fill('input[name="uname"]', process.env.CODINGBAT_EMAIL)
    await page.fill('input[name="pw"]', process.env.CODINGBAT_PASSWORD)
    await page.click('input[type="submit"]')
    await page.waitForLoadState('networkidle')

    // Check login success — after login, page should not have login form
    const loginForm = await page.$('input[name="uname"]')
    if (loginForm) {
        throw new Error('Login failed — check CODINGBAT_EMAIL and CODINGBAT_PASSWORD in .env')
    }
    log('Logged in successfully')
}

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

async function solveProblem(page, problemUrl) {
    await page.goto(`${BASE}${problemUrl}`)
    await page.waitForLoadState('networkidle')

    // Extract problem info
    const problemDesc = await page.$eval('div.minh', el => el.textContent.trim()).catch(() => '')

    // Get method signature from Ace editor
    const editorContent = await page.evaluate(() => {
        // eslint-disable-next-line no-undef
        return ace.edit('ace_div').getValue()
    })

    // Get test cases
    const testCases = await page.$$eval('table.board td:first-child', els =>
        els.map(el => el.textContent.trim()).join('\n')
    ).catch(() => '')

    // Check if already solved
    const alreadySolved = await page.evaluate(() => {
        const status = document.querySelector('div.cmsg')
        return status && status.textContent.includes('all correct')
    })

    if (alreadySolved) {
        return { status: 'already-solved', name: problemUrl }
    }

    // Extract just the method signature (first line typically)
    const methodSig = editorContent.split('{')[0].trim() + ' {'

    let lastCode = null
    let lastErrors = null

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
        log(`  Attempt ${attempt}/${MAX_RETRIES}`)

        // Generate solution
        const bodyCode = await generateSolution(
            problemDesc,
            methodSig,
            testCases,
            lastCode,
            lastErrors
        )

        // Build full code: signature + generated body
        const fullCode = editorContent.split('{')[0] + '{\n' + bodyCode + '\n}'

        // Clear editor and type solution
        await page.evaluate((code) => {
            // eslint-disable-next-line no-undef
            const editor = ace.edit('ace_div')
            editor.setValue(code, -1)
        }, fullCode)

        // Click Go button — debug: find the button
        const goBtn = await page.$('input[value="Go"]') || await page.$('button:has-text("Go")') || await page.$('#go')
        if (!goBtn) {
            const buttons = await page.$$eval('button, input[type="button"], input[type="submit"]', els => els.map(e => ({ tag: e.tagName, id: e.id, value: e.value, text: e.textContent, type: e.type })))
            log('  Available buttons: ' + JSON.stringify(buttons))
            throw new Error('Could not find Go button')
        }
        await goBtn.click()

        // Wait for results
        await page.waitForTimeout(3000)

        // Check results
        const results = await page.evaluate(() => {
            const rows = document.querySelectorAll('table.board tr')
            const lines = []
            let allPass = true
            for (const row of rows) {
                const cells = row.querySelectorAll('td')
                if (cells.length >= 2) {
                    const text = row.textContent.trim()
                    lines.push(text)
                    if (row.querySelector('td[bgcolor="red"]') || row.querySelector('.wng')) {
                        allPass = false
                    }
                }
            }
            // Also check for the "all correct" message
            const status = document.querySelector('div.cmsg')
            if (status && status.textContent.includes('all correct')) {
                allPass = true
            }
            return { allPass, lines: lines.join('\n') }
        })

        if (results.allPass) {
            return { status: 'solved', name: problemUrl, attempts: attempt }
        }

        lastCode = fullCode
        lastErrors = results.lines
        log(`  Failed — ${results.lines.split('\n').length} test results`)
    }

    return { status: 'failed', name: problemUrl, errors: lastErrors }
}

// ── Main ──

async function main() {
    if (!process.env.CODINGBAT_EMAIL || !process.env.CODINGBAT_PASSWORD) {
        console.error('Set CODINGBAT_EMAIL and CODINGBAT_PASSWORD in .env')
        process.exit(1)
    }
    if (!process.env.ANTHROPIC_API_KEY) {
        console.error('Set ANTHROPIC_API_KEY in .env')
        process.exit(1)
    }

    const browser = await chromium.launch({ headless: HEADLESS })
    const context = await browser.newContext()
    const page = await context.newPage()

    try {
        await login(page)

        let categories = await getCategories(page)

        // Filter categories if specified
        if (targetCategories.length > 0) {
            categories = categories.filter(c =>
                targetCategories.some(t => c.name.toLowerCase().includes(t.toLowerCase()))
            )
        }

        log(`Found ${categories.length} categories: ${categories.map(c => c.name).join(', ')}`)

        const results = { solved: 0, alreadySolved: 0, failed: 0, errors: [] }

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

        log('\n── Summary ──')
        log(`Solved: ${results.solved}`)
        log(`Already solved: ${results.alreadySolved}`)
        log(`Failed: ${results.failed}`)
        if (results.errors.length > 0) {
            log(`Failed problems:`)
            results.errors.forEach(e => log(`  - ${e.problem} (${BASE}${e.url})`))
        }

        // Save results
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
