ALTER POLICY tenant_isolation ON finance_methods WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER POLICY tenant_isolation ON finance_bookings WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER POLICY tenant_isolation ON finance_outflows WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER POLICY tenant_isolation ON finance_commands WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER POLICY tenant_isolation ON finance_allocations WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
ALTER POLICY tenant_isolation ON finance_allocation_reversals WITH CHECK ("tenantId" = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);
