DO $$
DECLARE
  retired_id uuid;
BEGIN
  FOR retired_id IN
    SELECT id FROM system_resources
    WHERE code IN ('system:resource:create', 'system:resource:update', 'system:resource:delete')
      AND deleted_at IS NULL
  LOOP
    -- Keep custom children under the closest surviving ancestor.
    UPDATE system_resources AS child
    SET parent_id = parent.parent_id, updated_at = now()
    FROM system_resources AS parent
    WHERE parent.id = retired_id AND child.parent_id = parent.id AND child.deleted_at IS NULL;

    DELETE FROM system_role_resources WHERE resource_id = retired_id;

    UPDATE system_resources
    SET deleted_at = now(), updated_at = now()
    WHERE id = retired_id;
  END LOOP;
END $$;
