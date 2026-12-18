DROP INDEX pending_reports;
-- One-time cutover from the previous eight migrations. Stop old writers first.
-- Retain every order, balance, receipt and ledger entry.
DROP TRIGGER book ON fills;
DROP TRIGGER reported ON reports;
DROP FUNCTION report_job();
DROP FUNCTION book();
DROP FUNCTION submit_command(int,int,text,jsonb,int,text,text);
DROP FUNCTION execution_step(text,int);
DROP FUNCTION simulate();
DROP FUNCTION reconcile(int);
DROP FUNCTION audit();
DROP FUNCTION trade(int,int,text,jsonb,int);
DROP FUNCTION emit_order(orders);
DROP FUNCTION portfolio(int,int);
DROP FUNCTION search_assets(text);
DROP VIEW assets;
