-- a tracked follow-up whose send outcome is unknown
UPDATE email_history SET status='unknown' WHERE id = (SELECT draft_history_id FROM quote_followup_sends LIMIT 1);
