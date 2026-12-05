CREATE TABLE "barcode_scan_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"barcode" text NOT NULL,
	"matched_product_id" uuid,
	"matched_variant_id" uuid,
	"status" "scan_status" DEFAULT 'verified' NOT NULL,
	"scanned_by" uuid,
	"terminal_id" text,
	"raw_input" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"alias_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "product_barcodes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"variant_id" uuid,
	"barcode" text NOT NULL,
	"type" "barcode_type" DEFAULT 'manufacturer' NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"unit_count" integer DEFAULT 1 NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_barcodes_unit_count_positive" CHECK ("product_barcodes"."unit_count" > 0)
);
--> statement-breakpoint
CREATE TABLE "product_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sku" text,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"cost_price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"stock_qty" integer DEFAULT 0 NOT NULL,
	"unit_conversion_factor" integer DEFAULT 1 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variants_price_nonneg" CHECK ("product_variants"."price" >= 0),
	CONSTRAINT "variants_cost_nonneg" CHECK ("product_variants"."cost_price" >= 0),
	CONSTRAINT "variants_factor_positive" CHECK ("product_variants"."unit_conversion_factor" > 0)
);
--> statement-breakpoint
ALTER TABLE "barcode_scan_history" ADD CONSTRAINT "barcode_scan_history_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcode_scan_history" ADD CONSTRAINT "barcode_scan_history_matched_product_id_products_id_fk" FOREIGN KEY ("matched_product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcode_scan_history" ADD CONSTRAINT "barcode_scan_history_matched_variant_id_product_variants_id_fk" FOREIGN KEY ("matched_variant_id") REFERENCES "public"."product_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "barcode_scan_history" ADD CONSTRAINT "barcode_scan_history_scanned_by_users_id_fk" FOREIGN KEY ("scanned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_aliases" ADD CONSTRAINT "product_aliases_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_aliases" ADD CONSTRAINT "product_aliases_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_barcodes" ADD CONSTRAINT "product_barcodes_variant_id_product_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "barcode_scans_business_created_idx" ON "barcode_scan_history" USING btree ("business_id","created_at");--> statement-breakpoint
CREATE INDEX "barcode_scans_business_barcode_idx" ON "barcode_scan_history" USING btree ("business_id","barcode");--> statement-breakpoint
CREATE UNIQUE INDEX "product_aliases_business_product_alias_uq" ON "product_aliases" USING btree ("business_id","product_id","alias_name");--> statement-breakpoint
CREATE INDEX "product_aliases_business_alias_idx" ON "product_aliases" USING btree ("business_id","alias_name");--> statement-breakpoint
CREATE UNIQUE INDEX "product_barcodes_business_barcode_uq" ON "product_barcodes" USING btree ("business_id","barcode");--> statement-breakpoint
CREATE INDEX "product_barcodes_business_product_idx" ON "product_barcodes" USING btree ("business_id","product_id");--> statement-breakpoint
CREATE INDEX "product_barcodes_business_variant_idx" ON "product_barcodes" USING btree ("business_id","variant_id");--> statement-breakpoint
CREATE INDEX "variants_business_product_idx" ON "product_variants" USING btree ("business_id","product_id");--> statement-breakpoint
CREATE UNIQUE INDEX "variants_business_sku_uq" ON "product_variants" USING btree ("business_id","sku");