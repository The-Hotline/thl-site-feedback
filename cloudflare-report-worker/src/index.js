// Site Feedback Report Worker
// JavaScript file
// National Domestic Violence Hotline Site Feedback Widget
// author: Chad Cleveland | National Domestic Violence Hotline | TheHotline.org

// Last Modified: '2026-12-31 08:38';

/*
Copyright (c) Effective as of timestamp above. National Domestic Violence Hotline.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:  

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.  

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

*/

// ---------- Settings ----------

const MIN_PASSWORD_LENGTH = 20;
const REPORT_DEFAULT_MIN_RESPONSES = 5;
const REPORT_MAX_PAGES = 20;
const MONTHS_PER_PAGE = 12;
const LOW_PERCENT = 20; // Months below this are red

// These stand in for an empty date field
const EARLIEST_DATE = "0001-01-01";
const LATEST_DATE = "9998-12-31";

const OVERALL_QUESTION = "Overall, did you find what you were looking for today?";

// Each question has its own "Use imported data" checkbox. They only show up if the database has imported clicks.
const QUESTIONS = ["overall_feedback", "page_feedback"];
const IMPORTED_DATA_COOKIE = "hide_imported";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 9999; // Browsers shorten this to their own limit, like 400 days in Chrome. Each visit starts it over.

export default {
    async fetch(request, env, ctx) {
        if (request.method !== "GET" && request.method !== "POST") {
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

        // The only POST requests are from the "Mark as edited" and "Undo" buttons
        if (request.method === "POST") {
            return await savePageEdit(request, requestUrl, env);
        }

        const hiddenImports = readHiddenImports(request);
        const toggledQuestion = requestUrl.searchParams.get("toggle");
        if (QUESTIONS.includes(toggledQuestion)) {
            return createToggleResponse(requestUrl, hiddenImports, toggledQuestion);
        }

        const filters = readReportFilters(requestUrl.searchParams);

        try {
            if (requestUrl.searchParams.get("format") === "csv") {
                return await createCsvResponse(env, filters, hiddenImports);
            }
            return await createReportResponse(env, filters, hiddenImports);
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

// ---------- Use imported data ----------

// Imported clicks have negative ids. The cookie lists the questions this person hid them for, like "page_feedback".
function readHiddenImports(request) {
    const cookies = (request.headers.get("Cookie") || "").split(";").map((cookie) => cookie.trim());
    const savedCookie = cookies.find((cookie) => cookie.startsWith(`${IMPORTED_DATA_COOKIE}=`)) || "";
    const savedQuestions = savedCookie.slice(IMPORTED_DATA_COOKIE.length + 1).split(".");
    return QUESTIONS.filter((question) => savedQuestions.includes(question));
}

function createCookieHeader(hiddenImports) {
    return `${IMPORTED_DATA_COOKIE}=${hiddenImports.join(".")}; Max-Age=${COOKIE_MAX_AGE}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

// Save the new choice, then go back to the report. The redirect drops "toggle" from the address, so reloading doesn't flip it again.
function createToggleResponse(requestUrl, hiddenImports, toggledQuestion) {
    const newHiddenImports = hiddenImports.includes(toggledQuestion)
        ? hiddenImports.filter((question) => question !== toggledQuestion)
        : [...hiddenImports, toggledQuestion];

    const reportUrl = new URL(requestUrl);
    reportUrl.searchParams.delete("toggle");
    reportUrl.hash = toggledQuestion;

    return new Response(null, {
        status: 303,
        headers: {
            "Location": reportUrl.href,
            "Set-Cookie": createCookieHeader(newHiddenImports),
            "Cache-Control": "no-store"
        }
    });
}

async function hasImportedClicks(env) {
    return (await env.DB.prepare("SELECT id FROM feedback_clicks WHERE id < 0 LIMIT 1").first()) !== null;
}

// ---------- Edited pages ----------

// The page_edits table is optional. Without it, the report works the same, but nobody can mark pages as edited.
async function loadPageEdits(env) {
    try {
        const { results } = await env.DB
            .prepare("SELECT site, page, edited_on FROM page_edits ORDER BY edited_on DESC, site, page")
            .all();
        return { canEdit: true, pageEdits: results };
    } catch (error) {
        if (error.message.includes("no such table")) {
            return { canEdit: false, pageEdits: [] };
        }
        throw error;
    }
}

async function savePageEdit(request, requestUrl, env) {
    // Browsers set this header themselves. It keeps other websites from sending this form for someone who is logged in.
    if (request.headers.get("Sec-Fetch-Site") !== "same-origin") {
        return createTextResponse("This change has to come from the report page.", 403);
    }

    try {
        const form = await request.formData();
        const site = String(form.get("site") || "");
        const page = String(form.get("page") || "");
        const editedOn = readDate(form.get("edited_on"));

        if (!site || !page.startsWith("/")) {
            return createTextResponse("The site or page is missing. Go back to the report, and try again.", 400);
        }

        if (form.get("action") === "undo") {
            await env.DB.prepare("DELETE FROM page_edits WHERE site = ?1 AND page = ?2").bind(site, page).run();
        } else {
            if (!editedOn || editedOn > formatDate(new Date())) {
                return createTextResponse("Enter a date that isn't in the future. Go back to the report, and try again.", 400);
            }
            // Marking a page again replaces its old date
            await env.DB
                .prepare(`
                    INSERT INTO page_edits (site, page, edited_on) VALUES (?1, ?2, ?3)
                    ON CONFLICT (site, page) DO UPDATE SET edited_on = excluded.edited_on`)
                .bind(site, page, editedOn)
                .run();
        }
    } catch (error) {
        console.error("Could not save the page edit:", error.message);
        return createTextResponse("Could not save this change. Check that the page_edits table was created.", 500);
    }

    // Go back to the report with the same filters
    const reportUrl = new URL(requestUrl);
    reportUrl.hash = "page_feedback";
    return new Response(null, { status: 303, headers: { "Location": reportUrl.href, "Cache-Control": "no-store" } });
}

// ---------- Dates and filters ----------

function formatDate(date) {
    return date.toISOString().slice(0, 10);
}

// The first day of a month, counting back from this month. 0 is this month, and 1 is last month.
function getMonthStart(monthsAgo) {
    const today = new Date();
    return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - monthsAgo, 1));
}

// The first day of a range that ends today. Today counts as one of the days.
function getRangeStart(days) {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - (days - 1));
    return formatDate(date);
}

// The date buttons
function getQuickRanges() {
    const today = formatDate(new Date());
    return [
        { name: "all", label: "All time", startDate: "", endDate: "" },
        { name: "30-days", label: "Last 30 days", startDate: getRangeStart(30), endDate: today },
        { name: "91-days", label: "Last 91 days", startDate: getRangeStart(91), endDate: today },
        { name: "365-days", label: "Last 365 days", startDate: getRangeStart(365), endDate: today }
    ];
}

// An empty date means there is no limit on that side
function readDate(value) {
    const isDate = /^\d{4}-\d{2}-\d{2}$/.test(value || "") && !Number.isNaN(Date.parse(value));
    return isDate ? value : "";
}

function readReportFilters(searchParams) {
    // A date button replaces whatever is in the date fields
    const quickRange = getQuickRanges().find((range) => range.name === searchParams.get("range"));
    let startDate = quickRange ? quickRange.startDate : readDate(searchParams.get("start"));
    let endDate = quickRange ? quickRange.endDate : readDate(searchParams.get("end"));
    if (startDate && endDate && startDate > endDate) {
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

// ---------- Counts ----------

async function loadCounts(env, startDate, endDate, hiddenImports, canEdit) {
    // Clicks on the day of an edit count as before it, because we don't know what time the page changed
    const editJoin = canEdit ? "LEFT JOIN page_edits AS edits ON edits.site = clicks.site AND edits.page = clicks.page" : "";
    const isBeforeEdit = canEdit ? "COALESCE(clicks.clicked_at < date(edits.edited_on, '+1 day'), 0)" : "0";

    const { results } = await env.DB
        .prepare(`
            SELECT
                strftime('%Y-%m', clicks.clicked_at) AS month,
                clicks.site,
                clicks.event,
                clicks.page,
                clicks.id < 0 AS is_imported,
                ${isBeforeEdit} AS is_before_edit,
                SUM(clicks.value = 'yes') AS yes_count,
                SUM(clicks.value = 'no') AS no_count
            FROM feedback_clicks AS clicks
            ${editJoin}
            WHERE clicks.clicked_at >= ?1 AND clicks.clicked_at < date(?2, '+1 day')
            GROUP BY month, clicks.site, clicks.event, clicks.page, is_imported, is_before_edit
            ORDER BY month DESC, clicks.site, clicks.event, clicks.page`)
        .bind(startDate || EARLIEST_DATE, endDate || LATEST_DATE)
        .all();

    return sumCountsBy(removeHiddenImports(results, hiddenImports), ["month", "site", "event", "page", "is_before_edit"]);
}

// The download has one row for each click
async function loadClicks(env, startDate, endDate, hiddenImports) {
    const { results } = await env.DB
        .prepare(`
            SELECT
                id < 0 AS is_imported,
                site,
                event,
                page,
                value,
                strftime('%Y-%m', clicked_at) AS month
            FROM feedback_clicks
            WHERE clicked_at >= ?1 AND clicked_at < date(?2, '+1 day')
            ORDER BY clicked_at DESC, id DESC`)
        .bind(startDate || EARLIEST_DATE, endDate || LATEST_DATE)
        .all();
    return removeHiddenImports(results, hiddenImports);
}

// Leave out imported clicks for the questions that have their checkbox off
function removeHiddenImports(rows, hiddenImports) {
    return rows.filter((row) => !row.is_imported || !hiddenImports.includes(row.event));
}

// I match any part of the page path, and ignore upper and lower case
function filterByPage(rows, pageSearch) {
    return rows.filter((row) => row.page.toLowerCase().includes(pageSearch.toLowerCase()));
}

function filterBySite(rows, site) {
    return site ? rows.filter((row) => row.site === site) : rows;
}

function isSamePage(a, b) {
    return a.site === b.site && a.page === b.page;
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

// I sort with this unrounded number, so 33.4% and 32.6% don't count as a tie
function getShareYes({ yes_count, no_count }) {
    return yes_count / (yes_count + no_count);
}

function getPercentYes(counts) {
    return Math.round(100 * getShareYes(counts));
}

// ---------- Report ----------

async function createReportResponse(env, filters, hiddenImports) {
    const { canEdit, pageEdits } = await loadPageEdits(env);

    // The months inside each page always show the last 12, whatever the date fields say
    const [allRows, recentRows, showCheckboxes] = await Promise.all([
        loadCounts(env, filters.startDate, filters.endDate, hiddenImports, canEdit),
        loadCounts(env, formatDate(getMonthStart(MONTHS_PER_PAGE - 1)), "", hiddenImports, canEdit),
        hasImportedClicks(env)
    ]);

    // Keep the chosen site in the list, even if it has no clicks in this date range
    const sites = [...new Set([...allRows.map((row) => row.site), filters.site])].filter(Boolean).sort();
    const siteRows = filterBySite(allRows, filters.site);

    // The page search doesn't change the overall score
    const [overall] = sumCountsBy(siteRows.filter((row) => row.event === "overall_feedback"), ["event"]);

    const pageRows = filterByPage(siteRows, filters.pageSearch).filter((row) => row.event === "page_feedback");
    // An edited page starts over, so only count its clicks from after the edit
    const pagesToReview = sumCountsBy(pageRows.filter((row) => !row.is_before_edit), ["site", "page"])
        .filter((row) => row.no_count > 0 && row.yes_count + row.no_count >= filters.minResponses)
        // Lowest percent yes first. If pages tie, the one with more "no" answers goes first.
        .sort((a, b) => getShareYes(a) - getShareYes(b) || b.no_count - a.no_count)
        .slice(0, REPORT_MAX_PAGES)
        .map((page) => ({
            ...page,
            editedOn: pageEdits.find((edit) => isSamePage(edit, page))?.edited_on,
            months: sumCountsBy(recentRows.filter((row) => row.event === "page_feedback" && isSamePage(row, page)), ["month"])
        }));

    // The before and after scores use all dates, so they don't change with the date fields
    const shownEdits = filterByPage(filterBySite(pageEdits, filters.site), filters.pageSearch).slice(0, REPORT_MAX_PAGES);
    const isAllTime = !filters.startDate && !filters.endDate;
    const editRows = shownEdits.length === 0 || isAllTime ? allRows : await loadCounts(env, "", "", hiddenImports, canEdit);
    const editedPages = shownEdits.map((edit) => {
        const rows = editRows.filter((row) => row.event === "page_feedback" && isSamePage(row, edit));
        const [before] = sumCountsBy(rows.filter((row) => row.is_before_edit), ["page"]);
        const [after] = sumCountsBy(rows.filter((row) => !row.is_before_edit), ["page"]);
        return { ...edit, before, after };
    });

    const html = renderReport({
        filters, sites, overall, pages: pagesToReview, editedPages, canEdit, hiddenImports, showCheckboxes
    });

    return new Response(html, {
        headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Set-Cookie": createCookieHeader(hiddenImports),
            "Cache-Control": "no-store",
            "X-Robots-Tag": "noindex",
            "Referrer-Policy": "no-referrer",
            // The report has no scripts, so block all of them
            "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'"
        }
    });
}

async function createCsvResponse(env, filters, hiddenImports) {
    const allClicks = await loadClicks(env, filters.startDate, filters.endDate, hiddenImports);
    const clicks = filterByPage(filterBySite(allClicks, filters.site), filters.pageSearch);

    // Each row is one click, so "yes" and "no" are 1 or 0. That way, they can be added up in a spreadsheet.
    const header = ["site", "page", "question", "yes", "no", "month", "imported data"];
    const rows = clicks.map((click) => [
        click.site, click.page, click.event, Number(click.value === "yes"), Number(click.value === "no"), click.month,
        click.is_imported ? "yes" : "no"
    ]);
    const csv = [header, ...rows]
        .map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(","))
        .join("\r\n");

    const fileName = ["site-feedback", filters.startDate && `from-${filters.startDate}`, filters.endDate && `to-${filters.endDate}`]
        .filter(Boolean)
        .join("-");

    return new Response(csv, {
        headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${fileName}.csv"`,
            "Cache-Control": "no-store"
        }
    });
}

// ---------- HTML ----------

// Page paths come from public requests, so escape everything before adding it to the HTML
function escapeHtml(text) {
    return String(text)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

function renderPercent(counts) {
    const percentYes = getPercentYes(counts);
    return `<span class="percent">
        <span class="track"><span class="bar" style="width: ${percentYes}%"></span></span>
        <span class="number">${percentYes}%</span>
        <span class="muted">of ${counts.yes_count + counts.no_count}</span>
    </span>`;
}

function renderDateRange({ startDate, endDate }) {
    if (startDate && endDate) {
        return `${startDate} to ${endDate}`;
    }
    if (startDate) {
        return `Since ${startDate}`;
    }
    return endDate ? `Through ${endDate}` : "All time";
}

// One page in the list. Selecting the row opens the last 12 months, from oldest to newest.
function renderPage(page, canEdit) {
    const months = Array.from({ length: MONTHS_PER_PAGE }, (_, index) =>
        formatDate(getMonthStart(MONTHS_PER_PAGE - 1 - index)).slice(0, 7)
    );

    const monthCells = months.map((month) => {
        const counts = page.months.find((row) => row.month === month);
        if (!counts) {
            return '<td class="muted">&ndash;</td>';
        }
        const percentYes = getPercentYes(counts);
        const className = percentYes === 0 ? "zero" : percentYes < LOW_PERCENT ? "low" : "";
        return `<td><span class="${className}">${percentYes}%</span> <span class="muted">of ${counts.yes_count + counts.no_count}</span></td>`;
    }).join("");

    const editForm = canEdit
        ? `<form class="edit" method="post">
            ${renderPageFields(page)}
            <label>Edited this page? <input type="date" name="edited_on" value="${formatDate(new Date())}" max="${formatDate(new Date())}" required></label>
            <button type="submit" name="action" value="mark">Mark as edited</button>
        </form>`
        : "";
    const editNote = page.editedOn ? `<span class="muted site">Edited ${page.editedOn}. Only newer responses count here.</span>` : "";

    return `<details>
        <summary class="columns">
            <span class="path">${renderPageLink(page)}<span class="muted site">${escapeHtml(page.site)}</span>${editNote}</span>
            <span class="count"><span class="hidden">No: </span>${page.no_count}</span>
            <span class="count"><span class="hidden">Yes: </span>${page.yes_count}</span>
            ${renderPercent(page)}
        </summary>
        <div class="months">
            <table>
                <thead><tr>${months.map((month) => `<th scope="col">${month}</th>`).join("")}</tr></thead>
                <tbody><tr>${monthCells}</tr></tbody>
            </table>
        </div>
        ${editForm}
    </details>`;
}

// Opens the page in a new tab
function renderPageLink({ site, page }) {
    return `<a href="${escapeHtml(`https://${site}${page}`)}" target="_blank" rel="noopener">${escapeHtml(page)}</a>`;
}

// These tell the Worker which page a form is for
function renderPageFields({ site, page }) {
    return `<input type="hidden" name="site" value="${escapeHtml(site)}"><input type="hidden" name="page" value="${escapeHtml(page)}">`;
}

function renderEditedPages(editedPages) {
    if (editedPages.length === 0) {
        return "";
    }

    const renderScore = (counts) => counts
        ? `${getPercentYes(counts)}% <span class="muted">of ${counts.yes_count + counts.no_count}</span>`
        : '<span class="muted">No responses</span>';

    const rows = editedPages.map((edit) => `<tr>
        <th scope="row">${renderPageLink(edit)}<span class="muted site">${escapeHtml(edit.site)}</span></th>
        <td>${edit.edited_on}</td>
        <td>${renderScore(edit.before)}</td>
        <td>${renderScore(edit.after)}</td>
        <td><form method="post">${renderPageFields(edit)}<button type="submit" name="action" value="undo" aria-label="Undo: ${escapeHtml(edit.page)}">Undo</button></form></td>
    </tr>`).join("");

    return `<section>
        <h2>Recently edited</h2>
        <p class="muted">Only responses from after the edit date count for these pages. They return to the list above when they have enough, and at least one is &ldquo;no.&rdquo;</p>
        <div class="list box scroll"><table class="edits">
            <thead><tr><th scope="col">Page</th><th scope="col">Edited</th><th scope="col">Yes before</th><th scope="col">Yes after</th><th scope="col"><span class="hidden">Undo</span></th></tr></thead>
            <tbody>${rows}</tbody>
        </table></div>
    </section>`;
}

function renderReport({ filters, sites, overall, pages, editedPages, canEdit, hiddenImports, showCheckboxes }) {
    const overallResult = overall
        ? `<p class="big">${getPercentYes(overall)}% yes</p>
           <p class="muted">${overall.yes_count} yes, ${overall.no_count} no</p>`
        : '<p class="big">&ndash;</p><p class="muted">No responses</p>';

    const quickRangeButtons = getQuickRanges().map((range) => {
        const isActive = range.startDate === filters.startDate && range.endDate === filters.endDate;
        return `<button type="submit" name="range" value="${range.name}" aria-pressed="${isActive}">${range.label}</button>`;
    }).join("");

    // These are buttons that look and act like checkboxes, so they work right away without any scripts
    const renderCheckbox = (question, groupName) => showCheckboxes
        ? `<button class="checkbox" type="submit" name="toggle" value="${question}" role="checkbox"
            aria-checked="${!hiddenImports.includes(question)}" aria-label="Use imported data: ${groupName}">Use imported data</button>`
        : "";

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
        --line: #ddd7de; --accent: #a93e92; --track: #f0dfec; --low: #b3261e; --button: #e4dce6; --button-hover: #d6cbd9; }
    @media (prefers-color-scheme: dark) {
        :root { --surface: #211e22; --page: #171518; --text: #f0edf1; --muted: #aea6b0;
            --line: #3d383f; --accent: #cf6bb9; --track: #45303f; --low: #ff8f85; --button: #453f48; --button-hover: #554d58; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--page); color: var(--text); font: 16px/1.5 system-ui, sans-serif; }
    main { max-width: 960px; margin: 0 auto; padding: 20px 16px 32px; }
    h1 { margin: 0 0 12px; font-size: 20px; line-height: 1.2; }
    h2 { margin: 0; font-size: 16px; line-height: 1.3; }
    p { margin: 0; }
    a { color: inherit; }
    section { margin-top: 24px; }
    label { display: grid; gap: 4px; font-size: 14px; color: var(--muted); }
    input, select, button { height: 36px; padding: 4px 10px; border: 1px solid var(--muted); border-radius: 6px;
        background: var(--surface); color: var(--text); font: inherit; }
    input[type="number"] { width: 100px; }
    input[type="search"], select { width: 100%; }
    button { padding: 4px 14px; background: var(--button); font-weight: 500; cursor: pointer; }
    button:hover { background: var(--button-hover); }
    button.primary, button.primary:hover { background: var(--text); color: var(--surface); }
    button[aria-pressed="true"], button[aria-pressed="true"]:hover { background: var(--accent); color: var(--surface); }
    button.checkbox, button.checkbox:hover { display: inline-flex; align-items: center; gap: 6px; padding: 0; border: 0;
        background: none; color: var(--muted); font-size: 14px; font-weight: 400; }
    button.checkbox::before { content: ""; width: 16px; height: 16px; border: 1px solid var(--muted); border-radius: 3px;
        font-size: 12px; line-height: 14px; text-align: center; }
    button.checkbox[aria-checked="true"]::before { content: "\\2713"; background: var(--accent); border-color: var(--accent); color: var(--surface); }
    .row { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; margin-top: 12px; }
    .quick { display: flex; flex-wrap: wrap; gap: 8px; }
    .grow { flex: 1 1 220px; }
    .top { align-items: center; justify-content: space-between; padding: 12px 16px; }
    .top h2 { font-size: 15px; font-weight: 500; }
    .box { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; }
    .big { margin-top: 4px; font-size: 25px; font-weight: 600; line-height: 1.2; }
    .muted { color: var(--muted); font-size: 14px; font-weight: 400; }
    .site { display: block; }
    .hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    .list { margin-top: 12px; overflow: hidden; }
    .columns { display: grid; grid-template-columns: minmax(0, 1fr) 48px 48px 200px; gap: 16px; padding: 6px 52px 6px 16px; }
    .labels { font-size: 14px; color: var(--muted); }
    .count { text-align: right; font-variant-numeric: tabular-nums; }
    details { border-top: 1px solid var(--line); }
    summary { position: relative; cursor: pointer; list-style: none; }
    summary::-webkit-details-marker { display: none; }
    summary::after { content: ""; position: absolute; right: 21px; top: 10px; width: 11px; height: 11px;
        border: solid var(--text); border-width: 0 2px 2px 0; transform: rotate(45deg); }
    details[open] > summary::after { top: 16px; transform: rotate(225deg); }
    summary:hover { background: var(--page); }
    summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    .path { overflow-wrap: anywhere; font-weight: 500; }
    .percent { display: flex; align-items: center; gap: 8px; height: 24px; white-space: nowrap; }
    .track { width: 100px; height: 10px; background: var(--track); border-radius: 0 4px 4px 0; }
    .bar { display: block; height: 100%; background: var(--accent); border-radius: 0 4px 4px 0; }
    .number { min-width: 44px; text-align: right; font-variant-numeric: tabular-nums; }
    .months { padding: 4px 16px 14px; overflow-x: auto; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; }
    caption { padding-bottom: 6px; text-align: left; color: var(--muted); }
    th, td { padding: 4px 6px; border: 1px solid var(--line); text-align: center; white-space: nowrap; }
    th { color: var(--muted); font-weight: 500; }
    td .muted { display: block; font-size: 13px; }
    .edit { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: end; padding: 0 16px 14px; }
    .scroll { position: relative; overflow-x: auto; }
    .edits th, .edits td { padding: 6px 16px; border-width: 1px 0 0; text-align: left; }
    .edits thead th { border-top: 0; font-size: 14px; }
    .edits tbody th { min-width: 200px; color: inherit; white-space: normal; overflow-wrap: anywhere; }
    .edits td .muted { display: inline; }
    .zero, .low { color: var(--low); }
    .zero { font-weight: 700; }
    .actions { display: grid; justify-items: start; }
    .empty { margin-top: 12px; }
    @media (max-width: 600px) {
        .columns { grid-template-columns: minmax(0, 1fr) 28px 28px 92px; gap: 8px; padding: 6px 34px 6px 8px; }
        summary::after { right: 12px; }
        summary .track { display: none; }
        .months { padding: 4px 8px 12px; }
        .edit { padding: 0 8px 12px; }
        .edits th, .edits td { padding: 6px 8px; }
    }
</style>
</head>
<body>
<main>
<form method="get">
    <!-- Pressing Enter in a field uses the first button, so this keeps it from picking a date button -->
    <button class="hidden" type="submit" tabindex="-1" aria-hidden="true">Refresh</button>

    <h1>Site feedback report</h1>

    <div class="row top box" id="overall_feedback">
        <div>
            <h2>${OVERALL_QUESTION}</h2>
            ${overallResult}
            <p class="muted">${renderDateRange(filters)}, ${filters.site ? escapeHtml(filters.site) : "all sites"}</p>
        </div>
        <div class="actions">
            <button type="submit" name="format" value="csv">Download Data</button>
            ${renderCheckbox("overall_feedback", "overall score")}
        </div>
    </div>

    <div class="row">
        <label>From <input type="date" name="start" value="${filters.startDate}"></label>
        <label>To <input type="date" name="end" value="${filters.endDate}"></label>
        <div class="quick" role="group" aria-label="Quick dates">${quickRangeButtons}</div>
    </div>
    <div class="row">
        <label>Site <select name="site"><option value="">All sites</option>${siteOptions}</select></label>
        <label>Minimum responses <input type="number" name="min" min="1" value="${filters.minResponses}"></label>
        <button class="primary" type="submit">Refresh</button>
    </div>

    <section id="page_feedback">
        <h2>Pages to review</h2>
        <div class="row">
            <label class="grow">Search pages <input type="search" name="page" value="${escapeHtml(filters.pageSearch)}" placeholder="/get-help"></label>
            ${renderCheckbox("page_feedback", "Pages to review")}
            <button class="primary" type="submit">Refresh</button>
        </div>
    </section>
</form>

    ${pages.length > 0
        ? `<div class="list box">
            <div class="columns labels" aria-hidden="true"><span>Page</span><span class="count">No</span><span class="count">Yes</span><span>Percent yes</span></div>
            ${pages.map((page) => renderPage(page, canEdit)).join("")}
        </div>`
        : '<p class="empty">No pages with a &ldquo;no&rdquo; answer match. Try a different page search, a lower minimum, or a longer date range.</p>'}

${renderEditedPages(editedPages)}
</main>
</body>
</html>`;
}