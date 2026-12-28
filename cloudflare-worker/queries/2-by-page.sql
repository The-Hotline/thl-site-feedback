-- "Was this specific page helpful?" by page, for the last 90 days
SELECT
    site,
    page,
    SUM(value = 'yes') AS yes_count,
    SUM(value = 'no') AS no_count,
    ROUND(100.0 * SUM(value = 'yes') / COUNT(*), 1) AS percent_yes
FROM feedback_clicks
WHERE event = 'page_feedback'
  AND clicked_at >= datetime('now', '-90 days')
GROUP BY site, page
ORDER BY COUNT(*) DESC, page;
