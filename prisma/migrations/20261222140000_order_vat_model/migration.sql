-- Expand-only migration. NULL denotes a pre-stage-3 writer; the reader resolves
-- it by the preserved nopCommerce payment-method marker. No historical money or
-- rows are rewritten, and old writers may continue inserting orders and invoices.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TYPE "VatModel" AS ENUM ('net', 'goods', 'lines');
ALTER TABLE "Order" ADD COLUMN "vatModel" "VatModel";
ALTER TABLE "Invoice" ADD COLUMN "vatSnapshot" JSONB;

-- During rollback an older application can still create goods orders and change
-- operational fields. It must not overwrite the financial data of a lines order.
CREATE FUNCTION protect_order_vat_model() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."vatModel" IS NOT NULL AND NEW."vatModel" IS DISTINCT FROM OLD."vatModel" THEN
    RAISE EXCEPTION 'Order VAT model is immutable';
  END IF;
  IF OLD."vatModel" = 'lines' AND
     ROW(NEW.items, NEW.subtotal, NEW.discount, NEW.delivery, NEW.tax, NEW.total, NEW."bonusSpent")
       IS DISTINCT FROM ROW(OLD.items, OLD.subtotal, OLD.discount, OLD.delivery, OLD.tax, OLD.total, OLD."bonusSpent")
     AND current_setting('hairshop.vat_writer', true) IS DISTINCT FROM 'lines' THEN
    RAISE EXCEPTION 'Financial edit requires a VAT-model-aware application';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_order_vat_model BEFORE UPDATE ON "Order"
FOR EACH ROW EXECUTE FUNCTION protect_order_vat_model();

-- Historical invoice snapshots are deliberately NULL; never infer them from
-- live mutable orders. A rollback writer may issue historical invoices only.
CREATE FUNCTION protect_invoice_vat_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."vatSnapshot" IS NULL AND EXISTS (
      SELECT 1 FROM "Order" WHERE id = NEW."orderId" AND "vatModel" = 'lines'
    ) THEN
      RAISE EXCEPTION 'Invoice requires a VAT-model-aware application';
    END IF;
  ELSIF NEW."vatSnapshot" IS DISTINCT FROM OLD."vatSnapshot" OR
      ROW(NEW."orderId", NEW.subtotal, NEW."taxAmount", NEW."taxRate", NEW.total, NEW.items)
        IS DISTINCT FROM ROW(OLD."orderId", OLD.subtotal, OLD."taxAmount", OLD."taxRate", OLD.total, OLD.items) THEN
    RAISE EXCEPTION 'Invoice financial snapshot is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_invoice_vat_snapshot BEFORE INSERT OR UPDATE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION protect_invoice_vat_snapshot();
COMMIT;
