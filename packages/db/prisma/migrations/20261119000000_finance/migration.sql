BEGIN;
CREATE TABLE finance_methods (
 "tenantId" uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
 id varchar(64) NOT NULL, title varchar(120) NOT NULL, kind varchar(30) NOT NULL,
 active boolean NOT NULL DEFAULT true, PRIMARY KEY ("tenantId",id)
);
-- Fixed legacy codes are stable method ids scoped to the tenant. No receipt is copied.
CREATE FUNCTION finance_seed_methods(t uuid) RETURNS void LANGUAGE sql AS $$
 INSERT INTO finance_methods ("tenantId",id,title,kind) VALUES
 (t,'CARD','کارت‌خوان','CARD'),(t,'CASH','نقد','CASH'),(t,'TRANSFER','انتقال','TRANSFER'),(t,'OTHER','سایر','OTHER') ON CONFLICT DO NOTHING;
$$;
ALTER TABLE client_booking_links ADD UNIQUE ("tenantId","bookingUid","clientId","doctorId");
CREATE TABLE finance_bookings (
 "tenantId" uuid NOT NULL, uid varchar(100) NOT NULL, patient uuid NOT NULL, doctor uuid NOT NULL,
 service varchar(64), catalog uuid, title text, price integer CHECK(price BETWEEN 0 AND 2000000000),
 deposit integer CHECK(deposit IS NULL OR (deposit >= 0 AND price IS NOT NULL AND deposit <= price)),
 cancelled boolean NOT NULL DEFAULT false, performed timestamptz, recorder uuid,
 PRIMARY KEY ("tenantId",uid), UNIQUE ("tenantId",patient,uid),
 FOREIGN KEY ("tenantId",uid,patient,doctor) REFERENCES client_booking_links("tenantId","bookingUid","clientId","doctorId") ON DELETE RESTRICT,
 FOREIGN KEY ("tenantId",catalog) REFERENCES clinic_services("tenantId",id) ON DELETE RESTRICT,
 FOREIGN KEY ("tenantId",recorder) REFERENCES tenant_memberships("tenantId","userId"),
 CHECK ((performed IS NULL) = (recorder IS NULL))
);
ALTER TABLE client_payments ALTER COLUMN method TYPE varchar(64), ADD COLUMN booking varchar(100), ADD COLUMN actor uuid,
 ADD UNIQUE ("tenantId",id),
 ADD FOREIGN KEY ("tenantId","clientId",booking) REFERENCES finance_bookings("tenantId",patient,uid),
 ADD FOREIGN KEY ("tenantId",actor) REFERENCES tenant_memberships("tenantId","userId");
ALTER TABLE client_payments DROP CONSTRAINT "client_payments_tenantId_clientId_fkey",
 ADD FOREIGN KEY ("tenantId","clientId") REFERENCES client_records("tenantId",id) ON DELETE RESTRICT;
CREATE TABLE finance_outflows (
 "tenantId" uuid NOT NULL, id uuid NOT NULL, receipt uuid, category varchar(100),
 amount integer NOT NULL CHECK(amount BETWEEN 1 AND 2000000000), method varchar(64) NOT NULL,
 at timestamptz NOT NULL, note varchar(500) NOT NULL, actor uuid NOT NULL,
 PRIMARY KEY ("tenantId",id), CHECK ((receipt IS NULL) = (category IS NOT NULL)),
 FOREIGN KEY ("tenantId",method) REFERENCES finance_methods("tenantId",id),
 FOREIGN KEY ("tenantId",receipt) REFERENCES client_payments("tenantId",id),
 FOREIGN KEY ("tenantId",actor) REFERENCES tenant_memberships("tenantId","userId")
);
DO $$ DECLARE t uuid; BEGIN FOR t IN SELECT id FROM tenants LOOP
 PERFORM set_config('app.current_tenant_id',t::text,true);
 PERFORM finance_seed_methods(t);
 INSERT INTO finance_bookings("tenantId",uid,patient,doctor) SELECT t,"bookingUid","clientId","doctorId" FROM client_booking_links WHERE "tenantId"=t;
 END LOOP; END $$;
ALTER TABLE client_payments ADD FOREIGN KEY ("tenantId",method) REFERENCES finance_methods("tenantId",id);
CREATE INDEX ON client_payments("tenantId",booking);
CREATE INDEX ON client_payments("tenantId","paidAt");
CREATE INDEX ON finance_outflows("tenantId",receipt);
CREATE INDEX ON finance_outflows("tenantId",at);
CREATE INDEX ON finance_bookings("tenantId",performed);
ALTER TABLE finance_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_methods FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_outflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_outflows FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON finance_methods USING ("tenantId"=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
CREATE POLICY tenant_isolation ON finance_outflows USING ("tenantId"=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
CREATE POLICY tenant_isolation ON finance_bookings USING ("tenantId"=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON finance_methods,finance_bookings,finance_outflows TO hmn_app;
GRANT UPDATE(active) ON finance_methods TO hmn_app;
GRANT UPDATE(performed,recorder,cancelled) ON finance_bookings TO hmn_app;
-- FOR SHARE conflicts with UPDATE(active); concurrent deactivation cannot slip past validation.
CREATE FUNCTION finance_active_method() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.method IN ('CARD','TRANSFER','OTHER','CASH') THEN PERFORM finance_seed_methods(NEW."tenantId"); END IF;
 PERFORM 1 FROM finance_methods WHERE "tenantId"=NEW."tenantId" AND id=NEW.method AND active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Inactive payment method' USING ERRCODE='23514'; END IF;
 RETURN NEW; END $$;
CREATE TRIGGER active_method BEFORE INSERT ON client_payments FOR EACH ROW EXECUTE FUNCTION finance_active_method();
CREATE TRIGGER active_method BEFORE INSERT ON finance_outflows FOR EACH ROW EXECUTE FUNCTION finance_active_method();
-- Enforce limits even for another writer using the app role. All writers use READ COMMITTED.
CREATE FUNCTION finance_check_amount() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ceiling integer; applied bigint;
BEGIN
 IF TG_TABLE_NAME='client_payments' THEN
  IF NEW.booking IS NULL THEN RETURN NEW; END IF;
  SELECT price INTO ceiling FROM finance_bookings WHERE "tenantId"=NEW."tenantId" AND uid=NEW.booking AND NOT cancelled FOR UPDATE;
  SELECT coalesce(sum(p."amountTomans"-(SELECT coalesce(sum(o.amount),0) FROM finance_outflows o WHERE o."tenantId"=p."tenantId" AND o.receipt=p.id)),0) INTO applied FROM client_payments p WHERE p."tenantId"=NEW."tenantId" AND p.booking=NEW.booking;
  IF ceiling IS NULL OR applied+NEW."amountTomans">ceiling THEN RAISE EXCEPTION 'Invalid booking allocation' USING ERRCODE='23514'; END IF;
 ELSE
  IF NEW.receipt IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.receipt::text, 17));
  SELECT "amountTomans" INTO ceiling FROM client_payments WHERE "tenantId"=NEW."tenantId" AND id=NEW.receipt;
  SELECT coalesce(sum(amount),0) INTO applied FROM finance_outflows WHERE "tenantId"=NEW."tenantId" AND receipt=NEW.receipt;
  IF ceiling IS NULL OR applied+NEW.amount>ceiling THEN RAISE EXCEPTION 'Invalid refund' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_amount BEFORE INSERT ON client_payments FOR EACH ROW EXECUTE FUNCTION finance_check_amount();
CREATE TRIGGER check_amount BEFORE INSERT ON finance_outflows FOR EACH ROW EXECUTE FUNCTION finance_check_amount();
CREATE TABLE finance_commands (
 "tenantId" uuid NOT NULL REFERENCES tenants, id uuid NOT NULL, payload jsonb NOT NULL,
 PRIMARY KEY ("tenantId",id)
);
ALTER TABLE finance_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_commands FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON finance_commands USING ("tenantId"=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON finance_commands TO hmn_app;
CREATE VIEW finance_movements WITH (security_invoker=true) AS
 SELECT "tenantId", id, "clientId" patient, booking, method, "amountTomans" amount, 'receipt'::text kind, "paidAt" at, note, actor, null::uuid receipt, null::text category FROM client_payments
 UNION ALL SELECT o."tenantId",o.id,p."clientId",p.booking,o.method,o.amount,CASE WHEN o.receipt IS NULL THEN 'expense' ELSE 'refund' END,o.at,o.note,o.actor,o.receipt,o.category FROM finance_outflows o LEFT JOIN client_payments p ON p."tenantId"=o."tenantId" AND p.id=o.receipt;
CREATE VIEW finance_balances WITH (security_invoker=true) AS
 SELECT b.*,coalesce(m.net,0)::bigint AS net,b.price-coalesce(m.net,0)::bigint AS balance FROM finance_bookings b LEFT JOIN
 (SELECT "tenantId",booking,sum(CASE WHEN kind='receipt' THEN amount ELSE -amount END) AS net FROM finance_movements WHERE booking IS NOT NULL GROUP BY "tenantId",booking) m ON m."tenantId"=b."tenantId" AND m.booking=b.uid;
GRANT SELECT ON finance_movements,finance_balances TO hmn_app;
COMMIT;
