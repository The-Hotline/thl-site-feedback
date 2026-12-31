// Old site feedback CSV to D1 SQL
// National Domestic Violence Hotline Site Feedback Widget
// author: Chad Cleveland | National Domestic Violence Hotline | TheHotline.org

// Last Modified: '2026-12-30 14:53';

import { readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";

// D1 allows 100 KB per SQL statement, so 700 rows leaves plenty of room
const ROWS_PER_STATEMENT = 700;
const REQUIRED_COLUMNS = ["Date", "Host", "Path", "Event", "Value", "Count"];

const quote = (text) => `'${text.replaceAll("'", "''")}'`;

const splitLines = (csvText) => csvText.replace("\uFEFF", "").trim().split(/\r?\n/);
const readHeaders = (headerLine) => headerLine.split(",").map((header) => header.trim());

// convert counts to clicks
export function csvToSql(csvText) {
    const [headerLine, ...lines] = splitLines(csvText);
    const headers = readHeaders(headerLine);
    const clicks = [];

    const missingColumns = REQUIRED_COLUMNS.filter((column) => !headers.includes(column));
    if (missingColumns.length > 0) {
        throw new Error([
            "Some columns are missing or have a different name.",
            `  Missing:      ${missingColumns.join(", ")}`,
            `  Your CSV has: ${headers.join(", ")}`,
            "Rename the columns in the first line of your CSV, and try again."
        ].join("\n"));
    }

    for (const line of lines) {
        const cells = line.split(",");
        if (cells.length !== headers.length) {
            throw new Error(`This line has the wrong number of columns: ${line}`);
        }
        const row = Object.fromEntries(headers.map((header, index) => [header, cells[index]]));

        // 20261211 and 2026-12-11 both become 2026-12-11 12:00:00. The CSV has no time of day, so I use noon.
        const clickedAt = row.Date.replace(/^(\d{4})-?(\d{2})-?(\d{2})$/, "$1-$2-$3 12:00:00");
        const values = [clickedAt, row.Host, row.Event, row.Value, row.Path]
            .map(quote)
            .join(", ");

        for (let count = 0; count < Number(row.Count); count++) {
            clicks.push(`(${-(clicks.length + 1)}, ${values})`);
        }
    }

    const statements = [];
    for (let start = 0; start < clicks.length; start += ROWS_PER_STATEMENT) {
        const rows = clicks.slice(start, start + ROWS_PER_STATEMENT).join(",\n");
        statements.push(`INSERT INTO feedback_clicks (id, clicked_at, site, event, value, page) VALUES\n${rows};\n`);
    }
    return statements;
}

// extra columns are fine, but ask first in case one of them was a mistake
async function confirmExtraColumns(csvText) {
    const extraColumns = readHeaders(splitLines(csvText)[0]).filter((header) => !REQUIRED_COLUMNS.includes(header));
    if (extraColumns.length === 0) {
        return true;
    }

    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question(`These columns will not be imported: ${extraColumns.join(", ")}. Continue? (yes/no) `);
    prompt.close();
    return ["y", "yes"].includes(answer.trim().toLowerCase());
}

async function run(csvPath) {
    const csvText = readFileSync(csvPath, "utf8");

    // check for missing columns before asking about extra ones
    const statements = csvToSql(csvText);
    if (!(await confirmExtraColumns(csvText))) {
        console.log("Stopped. No files were saved.");
        return;
    }

    statements.forEach((statement, index) => {
        writeFileSync(`import-${String(index + 1).padStart(2, "0")}.sql`, statement);
    });
    console.log(`Saved ${statements.length} files`);
}

// Only write files when I run this directly, not when I import the function
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        await run(process.argv[2]);
    } catch (error) {
        // show only the message, so it doesn't look like the script crashed
        console.error(`\n${error.message}\n\nNo files were saved.`);
        process.exitCode = 1;
    }
}