-- Run privately in the D1 console; replace the placeholder with your Gmail
-- or organization-managed Google Workspace email. Do not commit the edited file.
INSERT INTO eg_organizers(email,role,enabled)
VALUES(lower(trim('YOUR_VERIFIED_EMAIL@example.com')),'owner',1)
ON CONFLICT(email) DO UPDATE SET role='owner',enabled=1;
