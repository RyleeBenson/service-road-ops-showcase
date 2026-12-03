-- Throttle sign-in code requests per IP so the sign-up form can't be used to spam inboxes.
CREATE TABLE code_requests (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX code_requests_ip ON code_requests(ip, at);
