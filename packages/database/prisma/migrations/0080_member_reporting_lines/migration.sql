-- No authority is inferred from existing group membership or leadership.
ALTER TABLE public.tenant_members
  ADD COLUMN supervisor_member_id uuid,
  ADD COLUMN supervisor_since timestamptz(3),
  ADD CONSTRAINT tenant_members_tenant_id_supervisor_member_id_fkey
    FOREIGN KEY (tenant_id, supervisor_member_id)
    REFERENCES public.tenant_members (tenant_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT tenant_members_reporting_line_check CHECK (
    (supervisor_member_id IS NULL AND supervisor_since IS NULL) OR
    (supervisor_member_id IS NOT NULL AND supervisor_since IS NOT NULL AND
     supervisor_member_id <> id AND group_id IS NOT NULL AND role = 'EMPLOYEE' AND status = 'ACTIVE')
  );
CREATE INDEX tenant_members_tenant_id_supervisor_member_id_idx
  ON public.tenant_members (tenant_id, supervisor_member_id);
