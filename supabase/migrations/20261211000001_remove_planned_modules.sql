-- Remove three planned modules (Kumar, 9 Dec 2026): Introducer Intelligence, Content Studio and LinkedIn Outreach.
-- They were "coming soon" placeholders that were never built. Deleting them from app_modules also deletes their role
-- defaults and per-person switches (both reference app_modules with on delete cascade). Earlier audit log entries
-- that mention them are kept as they are. PI Requests, Product Comparison Matrix and Knowledge Hub are untouched.
delete from public.app_modules where key in ('introducer_intelligence', 'content_studio', 'linkedin_outreach');
