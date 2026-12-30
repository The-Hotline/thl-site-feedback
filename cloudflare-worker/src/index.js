// Site Feedback Worker
// JavaScript file
// National Domestic Violence Hotline Site Feedback Widget
// author: Chad Cleveland | National Domestic Violence Hotline | TheHotline.org

// Last Modified: '2026-12-30 08:48';

/*
Copyright (c) Effective as of timestamp above. National Domestic Violence Hotline.

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:  

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.  

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

*/

// ---------- Click Limit Settings ----------

// You can adjust these settings.
// Stop saving clicks after this many in one day (UTC). Set LIMIT_DAILY_CLICKS to false to turn this off.
// This limits database use. It can't stop requests from reaching the Worker, 
// so it can reduce bills if you choose to leave the Free plan, but THIS ISN'T A HARD LIMIT ON YOUR BILL.

const LIMIT_DAILY_CLICKS = true;
const MAX_DAILY_CLICKS = 10000;

// ---------- End Click Limit Settings ----------


const ALLOWED_EVENTS = ["page_feedback", "overall_feedback"];
const ALLOWED_VALUES = ["yes", "no"];
const MAX_PAGE_LENGTH = 500;

export default {
    async fetch(request, env) {
        if (request.method !== "POST") {
            return new Response("Method not allowed", { status: 405 });
        }

        // Browsers set this header themselves. If it says the click came from another site, reject it.
        // Older browsers don't send it, so missing headers get through.
        const fetchSite = request.headers.get("Sec-Fetch-Site");
        if (fetchSite && fetchSite !== "same-origin") {
            return new Response("Forbidden", { status: 403 });
        }

        const requestUrl = new URL(request.url);
        const event = requestUrl.searchParams.get("event");
        const value = requestUrl.searchParams.get("value");
        const page = requestUrl.searchParams.get("page");

        // Only accept what the widget sends
        const isValidClick =
            ALLOWED_EVENTS.includes(event) &&
            ALLOWED_VALUES.includes(value) &&
            page?.startsWith("/") &&
            page.length <= MAX_PAGE_LENGTH;

        if (!isValidClick) {
            return new Response("Bad request", { status: 400 });
        }

        try {
            if (LIMIT_DAILY_CLICKS && (await countClicksToday(env)) >= MAX_DAILY_CLICKS) {
                return new Response("Daily limit reached", { status: 429 });
            }

            // The table fills in the id and the time on its own
            await env.DB
                .prepare("INSERT INTO feedback_clicks (site, event, value, page) VALUES (?, ?, ?, ?)")
                .bind(requestUrl.hostname, event, value, page)
                .run();
        } catch (error) {
            console.error("Could not save feedback click:", error.message);
            return new Response("Could not save feedback", { status: 500 });
        }

        // 204 means "it worked, and there is nothing to send back"
        return new Response(null, { status: 204 });
    }
};

// Ids go up by one with each click, so subtracting today's first id from the newest id gives today's count without reading every row
async function countClicksToday(env) {
    const row = await env.DB
        .prepare(`
            SELECT (SELECT MAX(id) FROM feedback_clicks) - id + 1 AS clicks_today
            FROM feedback_clicks
            WHERE clicked_at >= date('now')
            ORDER BY clicked_at, id
            LIMIT 1`)
        .first();
    return row?.clicks_today ?? 0;
}
