-- Yes and no counts for each question, by month
SELECT
    strftime('%Y-%m', clicked_at) AS month,
    site,
    event AS question,
    SUM(value = 'yes') AS yes_count,
    SUM(value = 'no') AS no_count,
    ROUND(100.0 * SUM(value = 'yes') / COUNT(*), 1) AS percent_yes
FROM feedback_clicks
GROUP BY month, site, question
ORDER BY month DESC, site, question;
