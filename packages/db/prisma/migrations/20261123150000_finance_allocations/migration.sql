BEGIN;

-- Allocations are append-only. Reversals record how a refund affects an allocation.
CREATE TABLE finance_allocations (
  "tenantId" uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  receipt uuid NOT NULL,
  booking varchar(100) NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  actor uuid,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("tenantId", id),
  FOREIGN KEY ("tenantId", receipt) REFERENCES client_payments("tenantId", id),
  FOREIGN KEY ("tenantId", booking) REFERENCES finance_bookings("tenantId", uid),
  FOREIGN KEY ("tenantId", actor) REFERENCES tenant_memberships("tenantId", "userId")
);
CREATE INDEX ON finance_allocations ("tenantId", receipt);
CREATE INDEX ON finance_allocations ("tenantId", booking);
CREATE TABLE finance_allocation_reversals (
  "tenantId" uuid NOT NULL,
  allocation uuid NOT NULL,
  refund uuid NOT NULL,
  amount integer NOT NULL CHECK (amount > 0),
  PRIMARY KEY ("tenantId", allocation, refund),
  FOREIGN KEY ("tenantId", allocation) REFERENCES finance_allocations("tenantId", id),
  FOREIGN KEY ("tenantId", refund) REFERENCES finance_outflows("tenantId", id)
);
ALTER TABLE finance_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_allocations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON finance_allocations USING ("tenantId"=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
ALTER TABLE finance_allocation_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_allocation_reversals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON finance_allocation_reversals USING ("tenantId"=nullif(current_setting('app.current_tenant_id',true),'')::uuid);
GRANT SELECT, INSERT ON finance_allocations, finance_allocation_reversals TO hmn_app;

CREATE FUNCTION finance_validate_allocation() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE paid integer; patient_id uuid; booking_patient uuid; ceiling integer; is_cancelled boolean; allocated bigint; refunded bigint; booked bigint;
BEGIN
  -- The refund trigger uses the same receipt lock; a booking row serializes allocations from different receipts.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.receipt::text, 17));
  SELECT "amountTomans", "clientId" INTO paid, patient_id FROM client_payments WHERE "tenantId"=NEW."tenantId" AND id=NEW.receipt;
  SELECT patient, price, cancelled INTO booking_patient, ceiling, is_cancelled FROM finance_bookings WHERE "tenantId"=NEW."tenantId" AND uid=NEW.booking FOR UPDATE;
  SELECT coalesce(sum(a.amount - coalesce((SELECT sum(r.amount) FROM finance_allocation_reversals r WHERE r."tenantId"=a."tenantId" AND r.allocation=a.id),0)),0) INTO allocated FROM finance_allocations a WHERE a."tenantId"=NEW."tenantId" AND a.receipt=NEW.receipt;
  SELECT coalesce(sum(amount),0) INTO refunded FROM finance_outflows WHERE "tenantId"=NEW."tenantId" AND receipt=NEW.receipt;
  SELECT coalesce(sum(a.amount - coalesce((SELECT sum(r.amount) FROM finance_allocation_reversals r WHERE r."tenantId"=a."tenantId" AND r.allocation=a.id),0)),0) INTO booked FROM finance_allocations a WHERE a."tenantId"=NEW."tenantId" AND a.booking=NEW.booking;
  IF paid IS NULL OR ceiling IS NULL OR is_cancelled OR patient_id IS DISTINCT FROM booking_patient OR allocated + refunded + NEW.amount > paid OR booked + NEW.amount > ceiling THEN
    RAISE EXCEPTION 'Invalid receipt allocation' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_validate_allocation BEFORE INSERT ON finance_allocations FOR EACH ROW EXECUTE FUNCTION finance_validate_allocation();

CREATE FUNCTION finance_allocate_direct_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.booking IS NOT NULL THEN
  INSERT INTO finance_allocations("tenantId", receipt, booking, amount, actor) VALUES (NEW."tenantId", NEW.id, NEW.booking, NEW."amountTomans", NEW.actor);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finance_allocate_direct_receipt AFTER INSERT ON client_payments FOR EACH ROW EXECUTE FUNCTION finance_allocate_direct_receipt();

CREATE FUNCTION finance_validate_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocation_receipt uuid; allocation_amount integer; refund_receipt uuid; refund_amount integer; reversed_allocation bigint; reversed_refund bigint;
BEGIN
 SELECT receipt, amount INTO allocation_receipt, allocation_amount FROM finance_allocations WHERE "tenantId"=NEW."tenantId" AND id=NEW.allocation;
 SELECT receipt, amount INTO refund_receipt, refund_amount FROM finance_outflows WHERE "tenantId"=NEW."tenantId" AND id=NEW.refund;
 IF allocation_receipt IS NULL OR refund_receipt IS DISTINCT FROM allocation_receipt THEN RAISE EXCEPTION 'Invalid refund allocation' USING ERRCODE='23514'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended(allocation_receipt::text, 17));
 SELECT coalesce(sum(amount),0) INTO reversed_allocation FROM finance_allocation_reversals WHERE "tenantId"=NEW."tenantId" AND allocation=NEW.allocation;
 SELECT coalesce(sum(amount),0) INTO reversed_refund FROM finance_allocation_reversals WHERE "tenantId"=NEW."tenantId" AND refund=NEW.refund;
 IF reversed_allocation+NEW.amount>allocation_amount OR reversed_refund+NEW.amount>refund_amount THEN RAISE EXCEPTION 'Invalid refund allocation' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finance_validate_reversal BEFORE INSERT ON finance_allocation_reversals FOR EACH ROW EXECUTE FUNCTION finance_validate_reversal();

CREATE FUNCTION finance_reverse_refund_allocations() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE remaining bigint; unallocated bigint; item record; taken integer;
BEGIN
 IF NEW.receipt IS NULL THEN RETURN NEW; END IF;
 -- finance_check_amount already holds the receipt advisory lock.
 SELECT p."amountTomans" - coalesce((SELECT sum(o.amount) FROM finance_outflows o WHERE o."tenantId"=p."tenantId" AND o.receipt=p.id AND o.id<>NEW.id),0) - coalesce((SELECT sum(a.amount - coalesce((SELECT sum(r.amount) FROM finance_allocation_reversals r WHERE r."tenantId"=a."tenantId" AND r.allocation=a.id),0)) FROM finance_allocations a WHERE a."tenantId"=p."tenantId" AND a.receipt=p.id),0)
 INTO unallocated FROM client_payments p WHERE p."tenantId"=NEW."tenantId" AND p.id=NEW.receipt;
 remaining := greatest(NEW.amount - greatest(unallocated,0),0);
 FOR item IN SELECT a.id, a.amount - coalesce((SELECT sum(r.amount) FROM finance_allocation_reversals r WHERE r."tenantId"=a."tenantId" AND r.allocation=a.id),0) AS available FROM finance_allocations a WHERE a."tenantId"=NEW."tenantId" AND a.receipt=NEW.receipt ORDER BY a."createdAt" DESC, a.id DESC LOOP
  EXIT WHEN remaining=0;
  taken := least(remaining, item.available);
  IF taken>0 THEN INSERT INTO finance_allocation_reversals("tenantId",allocation,refund,amount) VALUES(NEW."tenantId",item.id,NEW.id,taken); remaining := remaining-taken; END IF;
 END LOOP;
 IF remaining<>0 THEN RAISE EXCEPTION 'Insufficient receipt balance' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER finance_reverse_refund_allocations AFTER INSERT ON finance_outflows FOR EACH ROW EXECUTE FUNCTION finance_reverse_refund_allocations();

-- Backfill any directly linked receipts. This migration is applied under the tenant RLS context.
DO $$ DECLARE t uuid; BEGIN FOR t IN SELECT id FROM tenants LOOP
 PERFORM set_config('app.current_tenant_id',t::text,true);
 INSERT INTO finance_allocations("tenantId",receipt,booking,amount,actor)
 SELECT "tenantId",id,booking,"amountTomans",actor FROM client_payments WHERE "tenantId"=t AND booking IS NOT NULL;
 END LOOP; END $$;

CREATE OR REPLACE VIEW finance_balances WITH (security_invoker=true) AS
 SELECT b.*,coalesce(m.net,0)::bigint AS net,b.price-coalesce(m.net,0)::bigint AS balance FROM finance_bookings b LEFT JOIN
 (SELECT a."tenantId",a.booking,sum(a.amount - coalesce((SELECT sum(r.amount) FROM finance_allocation_reversals r WHERE r."tenantId"=a."tenantId" AND r.allocation=a.id),0)) AS net FROM finance_allocations a GROUP BY a."tenantId",a.booking) m ON m."tenantId"=b."tenantId" AND m.booking=b.uid;
COMMIT;
