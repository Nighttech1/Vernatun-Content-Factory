WITH meetings AS (
    SELECT e.id, ((e.start_at AT TIME ZONE 'UTC') AT TIME ZONE 'Europe/Moscow')::date AS day,
           d.slug AS direction, d.title AS title, count(b.event_id)::integer AS registrations
    FROM events e
    JOIN departments d ON d.id = e.department_id
    LEFT JOIN bookings b ON b.event_id = e.id AND b.status = 'confirmed'
    WHERE e.status IN ('published', 'completed')
      AND e.start_at >= (timestamp '2000-01-01' AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'UTC'
      AND e.start_at < (timestamp '2100-01-01' AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'UTC'
    GROUP BY e.id, day, d.slug, d.title
)
SELECT to_char(day, 'YYYY-MM-DD') AS date, direction, title,
       sum(registrations)::integer AS registrations, count(*)::integer AS meetings
FROM meetings
GROUP BY day, direction, title
ORDER BY day, title, direction
