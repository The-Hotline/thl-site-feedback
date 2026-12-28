-- The 20 most recent clicks. Use this to check that setup worked.
SELECT clicked_at, site, event, value, page
FROM feedback_clicks
ORDER BY id DESC
LIMIT 20;
