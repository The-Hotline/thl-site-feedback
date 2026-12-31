# Import old site feedback

Turn a CSV of old feedback into SQL for your `site-feedback` database in Cloudflare.

This is a common format for data from Google Analytics 4 (GA4), but it works with data from any tool if you format it like this.

You need [Node.js](https://nodejs.org) 22 or newer, and the database from the [setup guide](https://thehotline.atlassian.net/wiki/external/MGViOWM1YjkyNDg5NDUyZTllMmZmY2M3OGQ2NzI4ODY).

## 1. Get your CSV ready

Create a project folder.
Create a CSV file named sql-for-cloudflare-d1.csv in that folder.
Match this format, exactly.

| Date | Host | Path | Event | Value | Count |
|---|---|---|---|---|---|
| 20260701 | www.thehotline.org | / | overall_feedback | yes | 8421 |
| 20260701 | www.thehotline.org | / | overall_feedback | no | 679 |
| 20260701 | www.thehotline.org | /get-help/ | page_feedback | yes | 5873 |
| 20260701 | www.thehotline.org | /get-help/ | page_feedback | no | 341 |
| 20260701 | www.thehotline.org | /get-help/ | overall_feedback | yes | 7578 |
| 20260701 | www.thehotline.org | /get-help/ | overall_feedback | no | 1156 |
| 20260702 | espanol.thehotline.org | /recursos/ | page_feedback | yes | 89 |
| 20260702 | www.loveisrespect.org | / | overall_feedback | yes | 5876 |
| 20260702 | www.loveisrespect.org | / | overall_feedback | no | 232 |

- **Date:** year, month, and day, like `20260701`. No spaces or other characters. [07-01-26 to 20260701]
- **Host:** your site's root domain, without `https://`. i.e. www.thehotline.org, espanol.thehotline.org
- **Path:** the part of the page's address after the host, starting with `/`. (i.e. /get-help, /resources/when-my-partner-threatens-suicide)
- **Event:** `page_feedback` ("Was this specific page helpful?") or `overall_feedback` ("Overall, did you find what you were looking for today?")
- **Value:** `yes` or `no`, in lowercase
- **Count:** a whole number, with no commas

Delete any rows with other values, such as `(not set)`, and any total rows. None of your values can have a comma in them. The columns can be in any order, and extra columns are ignored.

## 2. Make the SQL files

Cope this file into the project folder. Put your CSV in the same folder. Open this folder in a terminal. 
Run: **node csv-to-sql.js my-ga4-data.csv**

This saves one or more files, named `import-01.sql`, `import-02.sql`, and so on.

## 3. Import them

1. In Cloudflare, go to **D1 SQL database**, open `site-feedback`, and select **Console**.
2. Paste in the contents of one file, and select **Execute**. Repeat for each file.
3. Run this to check the number of imported clicks. It should match the total of your **Count** column.

```sql
SELECT COUNT(*) FROM feedback_clicks WHERE id < 0;
```

To undo the import, run this. It only deletes imported clicks.

```sql
DELETE FROM feedback_clicks WHERE id < 0;
```

## The rules

The script follows the first two rules for you. If you import data another way, you need to follow all of them yourself.

- **Add one row for each click, not a count.** Tools like GA4 give you counts, such as 3 "yes" answers on one page in one day. That needs to become 3 separate rows.
- **Give every imported row its own negative `id`,** such as -1, -2, and -3. New clicks always get positive ids, so this keeps the two apart. Without an `id`, the row will look like a new click, and it can count toward the Worker's daily limit.
- **Use the same values as the widget.** The `event` must be `page_feedback` or `overall_feedback`, and the `value` must be `yes` or `no`. Write `clicked_at` in UTC, like `2026-07-01 12:00:00`. Count rows have no time of day, so the script uses noon.

## In your report

The report includes imported clicks by default. Once you have some, each part of the report has an **Include older data** checkbox, so you can leave them out.

The setup guide's SQL queries also include imported clicks. To leave them out, add `id > 0` to the query's `WHERE` conditions.