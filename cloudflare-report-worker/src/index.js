// Site Feedback Report Worker
// JavaScript file
// National Domestic Violence Hotline Site Feedback Widget
// author: Chad Cleveland | National Domestic Violence Hotline | TheHotline.org

// Last Modified: '2026-12-30 11:01';

/*
Copyright (c) Effective as of timestamp above. National Domestic Violence Hotline.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:  

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.  

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

*/

// ---------- Password Settings ----------

const MIN_PASSWORD_LENGTH = 20;
const REPORT_DEFAULT_DAYS = 90;
const REPORT_DEFAULT_MIN_RESPONSES = 5;
const REPORT_MAX_PAGES = 5;

// The report shows the questions in this order, from left to right
const QUESTION_LABELS = {
    page_feedback: "Was this specific page helpful?",
    overall_feedback: "Overall, did you find what you were looking for today?"
};

export default {
    async fetch(request, env, ctx) {
        if (request.method !== "GET") {
            return new Response("Method not allowed", { status: 405 });
        }

        // This Worker answers every path with the report. Browsers ask for /favicon.ico on their own, so without this check, that request would also run the database query.        
        const requestUrl = new URL(request.url);
        if (requestUrl.pathname === "/favicon.ico") {
            return new Response(null, { status: 404 });
        }

        const deniedResponse = await checkLogin(request, env, ctx);
        if (deniedResponse) {
            return deniedResponse;
        }

        const filters = readReportFilters(requestUrl.searchParams);

        try {
            if (requestUrl.searchParams.get("format") === "csv") {
                return await createCsvResponse(env, filters);
            }
            return await createReportResponse(env, filters);
        } catch (error) {
            console.error("Could not load the report:", error.message);
            return new Response("Could not load the report. Check that the DB binding is set up.", { status: 500 });
        }
    }
};

// ---------- Login ----------

async function checkLogin(request, env, ctx) {
    // Cloudflare only sets ctx.access after someone logs in through Cloudflare Access
    if (ctx.access) {
        return null;
    }

    if (!env.REPORT_PASSWORD) {
        return createTextResponse("This report is not set up yet. Add a password or turn on Cloudflare Access.", 403);
    }
    if (env.REPORT_PASSWORD.length < MIN_PASSWORD_LENGTH) {
        return createTextResponse(`REPORT_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`, 403);
    }

    const enteredPassword = readEnteredPassword(request);
    if (enteredPassword !== null && (await isSamePassword(enteredPassword, env.REPORT_PASSWORD))) {
        return null;
    }

    // This header makes the browser ask for a user name and password
    return createTextResponse("Password required", 401, {
        "WWW-Authenticate": 'Basic realm="Site feedback report", charset="UTF-8"'
    });
}

function createTextResponse(text, status, headers = {}) {
    return new Response(text, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

// The browser sends "Basic " and then "username:password" in base64. The user name can be anything.
function readEnteredPassword(request) {
    const [scheme, encoded] = (request.headers.get("Authorization") || "").split(" ");
    if (scheme.toLowerCase() !== "basic" || !encoded) {
        return null;
    }
    try {
        const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
        const decoded = new TextDecoder().decode(bytes);
        const separatorIndex = decoded.indexOf(":");
        return separatorIndex === -1 ? null : decoded.slice(separatorIndex + 1);
    } catch {
        return null;
    }
}

// Compare hashes in constant time, so response times don't give hints about the password
async function isSamePassword(enteredPassword, realPassword) {
    const encoder = new TextEncoder();
    const [enteredHash, realHash] = await Promise.all([
        crypto.subtle.digest("SHA-256", encoder.encode(enteredPassword)),
        crypto.subtle.digest("SHA-256", encoder.encode(realPassword))
    ]);
    return crypto.subtle.timingSafeEqual(enteredHash, realHash);
}

// ---------- Report ----------

function readReportFilters(searchParams) {
    const today = new Date();
    const defaultStart = new Date(today);
    defaultStart.setUTCDate(defaultStart.getUTCDate() - (REPORT_DEFAULT_DAYS - 1));

    let startDate = readDate(searchParams.get("start"), formatDate(defaultStart));
    let endDate = readDate(searchParams.get("end"), formatDate(today));
    if (startDate > endDate) {
        [startDate, endDate] = [endDate, startDate];
    }

    const minResponses = Number.parseInt(searchParams.get("min"), 10);

    return {
        startDate,
        endDate,
        site: searchParams.get("site") || "",
        pageSearch: (searchParams.get("page") || "").trim(),
        minResponses: minResponses >= 1 ? minResponses : REPORT_DEFAULT_MIN_RESPONSES
    };
}

function formatDate(date) {
    return date.toISOString().slice(0, 10);
}

// Use the fallback if the date is missing or isn't a real date
function readDate(value, fallback) {
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(value || "") && !Number.isNaN(Date.parse(value));
    return isDate ? value : fallback;
}

// Load the counts for the date range with one query, to keep database reads low
async function loadCounts(env, filters) {
    const { results } = await env.DB
        .prepare(`
            SELECT
                strftime('%Y-%m', clicked_at) AS month,
                site,
                event,
                page,
                SUM(value = 'yes') AS yes_count,
                SUM(value = 'no') AS no_count
            FROM feedback_clicks
            WHERE clicked_at >= ?1 AND clicked_at < date(?2, '+1 day')
            GROUP BY month, site, event, page
            ORDER BY month DESC, site, event, page`)
        .bind(filters.startDate, filters.endDate)
        .all();

    // Keep the chosen site in the list, even if it has no clicks in this date range
    const sites = [...new Set([...results.map((row) => row.site), filters.site])].filter(Boolean).sort();

    // I match any part of the page path, and ignore upper and lower case
    const pageSearch = filters.pageSearch.toLowerCase();
    const rows = results.filter((row) =>
        (!filters.site || row.site === filters.site) && row.page.toLowerCase().includes(pageSearch)
    );
    return { sites, rows };
}

// Add up the yes and no counts for rows that have the same values in these fields
function sumCountsBy(rows, fields) {
    const groups = new Map();
    for (const row of rows) {
        const key = JSON.stringify(fields.map((field) => row[field]));
        const group = groups.get(key);
        if (group) {
            group.yes_count += row.yes_count;
            group.no_count += row.no_count;
        } else {
            groups.set(key, { ...row });
        }
    }
    return [...groups.values()];
}

async function createReportResponse(env, filters) {
    const { sites, rows } = await loadCounts(env, filters);

    const pagesToReview = sumCountsBy(rows.filter((row) => row.event === "page_feedback"), ["site", "page"])
        .filter((row) => row.no_count > 0 && row.yes_count + row.no_count >= filters.minResponses)
        // Lowest percent yes first. If pages tie, the one with more "no" answers goes first.
        .sort((a, b) => getShareYes(a) - getShareYes(b) || b.no_count - a.no_count)
        .slice(0, REPORT_MAX_PAGES);

    const html = renderReport({
        filters,
        sites,
        totals: sumCountsBy(rows, ["event"]),
        months: sumCountsBy(rows, ["month", "event"]),
        pages: pagesToReview
    });

    return new Response(html, {
        headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex",
            "Referrer-Policy": "no-referrer",
            // The report has no scripts, so block all of them
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
        }
    });
}

async function createCsvResponse(env, filters) {
    const { rows: counts } = await loadCounts(env, filters);

    const header = ["site", "question", "page", "yes", "no", "percent_yes", "month"];
    const rows = counts.map((row) => [
        row.site, row.event, row.page, row.yes_count, row.no_count, getPercentYes(row), row.month
    ]);
    const csv = [header, ...rows]
        .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(","))
        .join("\r\n");

    return new Response(csv, {
        headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="site-feedback-${filters.startDate}-to-${filters.endDate}.csv"`,
            "Cache-Control": "no-store"
        }
    });
}

// I sort with this unrounded number, so 33.4% and 32.6% don't count as a tie
function getShareYes({ yes_count, no_count }) {
    return yes_count / (yes_count + no_count);
}

function getPercentYes(counts) {
    return Math.round(100 * getShareYes(counts));
}

// Page paths come from public requests, so escape everything before adding it to the HTML
function escapeHtml(text) {
    return String(text)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

function renderPercentCell(counts) {
    if (!counts) {
        return '<td class="muted">No responses</td>';
    }
    const percentYes = getPercentYes(counts);
    const total = counts.yes_count + counts.no_count;
    return `<td title="${counts.yes_count} yes, ${counts.no_count} no">
        <div class="percent">
            <span class="track"><span class="bar" style="width: ${percentYes}%"></span></span>
            <span class="number">${percentYes}%</span>
            <span class="muted">of ${total}</span>
        </div>
    </td>`;
}

function renderReport({ filters, sites, totals, months, pages }) {
    const events = Object.keys(QUESTION_LABELS);

    const totalCards = events.map((event) => {
        const counts = totals.find((row) => row.event === event);
        const result = counts
            ? `<p class="big">${getPercentYes(counts)}% yes</p>
               <p class="muted">${counts.yes_count} yes, ${counts.no_count} no</p>`
            : '<p class="big">&ndash;</p><p class="muted">No responses</p>';
        return `<div class="card"><h2>${QUESTION_LABELS[event]}</h2>${result}</div>`;
    }).join("");

    const monthNames = [...new Set(months.map((row) => row.month))];
    const monthRows = monthNames.map((month) => {
        const cells = events.map((event) =>
            renderPercentCell(months.find((row) => row.month === month && row.event === event))
        );
        return `<tr><th scope="row">${month}</th>${cells.join("")}</tr>`;
    }).join("");

    const pageRows = pages.map((row) => `<tr>
        <th scope="row"><a href="${escapeHtml(`https://${row.site}${row.page}`)}">${escapeHtml(row.page)}</a>
            <span class="muted site">${escapeHtml(row.site)}</span></th>
        <td class="count">${row.no_count}</td>
        <td class="count">${row.yes_count}</td>
        ${renderPercentCell(row)}
    </tr>`).join("");

    const siteOptions = sites.map((site) =>
        `<option value="${escapeHtml(site)}"${site === filters.site ? " selected" : ""}>${escapeHtml(site)}</option>`
    ).join("");

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Site feedback report</title>
<style>
    :root { color-scheme: light dark; --surface: #ffffff; --page: #f7f5f8; --text: #252225; --muted: #655f66;
        --line: #ddd7de; --accent: #a93e92; --track: #f0dfec; }
    @media (prefers-color-scheme: dark) {
        :root { --surface: #211e22; --page: #171518; --text: #f0edf1; --muted: #aea6b0;
            --line: #3d383f; --accent: #cf6bb9; --track: #45303f; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--page); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
    main { max-width: 960px; margin: 0 auto; padding: 20px 16px 32px; }
    h1 { margin: 0 0 12px; font-size: 20px; line-height: 1.2; }
    h2 { margin: 0; font-size: 16px; line-height: 1.3; }
    p { margin: 0; }
    a { color: inherit; }
    form { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; }
    label { display: grid; gap: 4px; font-size: 14px; color: var(--muted); }
    label.full { flex-basis: 100%; }
    input, select, button { height: 36px; padding: 4px 10px; border: 1px solid var(--muted); border-radius: 6px;
        background: var(--surface); color: var(--text); font: inherit; }
    input[type="number"] { width: 100px; }
    button { cursor: pointer; }
    button.primary { background: var(--text); border-color: var(--text); color: var(--surface); }
    section { margin-top: 24px; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 16px; }
    .card { padding: 12px 16px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
    .card h2 { font-size: 15px; font-weight: 500; }
    .big { margin-top: 4px; font-size: 25px; font-weight: 600; line-height: 1.2; }
    .muted { color: var(--muted); font-size: 14px; font-weight: 400; }
    .site { display: block; }
    .table { margin-top: 8px; overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px 16px; text-align: left; vertical-align: top; border-top: 1px solid var(--line); }
    thead th { border-top: 0; font-size: 14px; color: var(--muted); font-weight: 500; }
    tbody th { font-weight: 500; overflow-wrap: anywhere; min-width: 120px; }
    .count { text-align: right; font-variant-numeric: tabular-nums; }
    .percent { display: flex; align-items: center; gap: 8px; white-space: nowrap; }
    .track { width: 100px; height: 10px; background: var(--track); border-radius: 0 4px 4px 0; }
    .bar { display: block; height: 100%; background: var(--accent); border-radius: 0 4px 4px 0; }
    .number { min-width: 44px; text-align: right; font-variant-numeric: tabular-nums; }
    .empty { margin-top: 12px; }
    @media (max-width: 600px) {
        th, td { padding: 6px 8px; }
        .track { width: 32px; }
    }
</style>
</head>
<body>
<main>
    <h1>Site feedback report</h1>
    <form method="get">
        <label>From <input type="date" name="start" value="${filters.startDate}"></label>
        <label>To <input type="date" name="end" value="${filters.endDate}"></label>
        <label>Site <select name="site"><option value="">All sites</option>${siteOptions}</select></label>
        <label>Minimum responses <input type="number" name="min" min="1" value="${filters.minResponses}"></label>
        <button class="primary" type="submit">Update</button>
        <button type="submit" name="format" value="csv">Download Data</button>
        <label class="full">Search pages <input type="search" name="page" value="${escapeHtml(filters.pageSearch)}" placeholder="/get-help"></label>
    </form>

    <div class="cards">${totalCards}</div>

    <section>
        <h2>Pages to review</h2>
        ${pageRows
            ? `<div class="table"><table>
                <thead><tr><th scope="col">Page</th><th scope="col" class="count">No</th><th scope="col" class="count">Yes</th><th scope="col">Percent yes</th></tr></thead>
                <tbody>${pageRows}</tbody>
            </table></div>`
            : '<p class="empty">No pages with a &ldquo;no&rdquo; answer match. Try a different page search, a lower minimum, or a longer date range.</p>'}
    </section>

    <section>
        <h2>Percent yes by month</h2>
        ${monthRows
            ? `<div class="table"><table>
                <thead><tr><th scope="col">Month</th>${events.map((event) => `<th scope="col">${QUESTION_LABELS[event]}</th>`).join("")}</tr></thead>
                <tbody>${monthRows}</tbody>
            </table></div>`
            : '<p class="empty">No responses match these filters.</p>'}
    </section>
</main>
</body>
</html>`;
}