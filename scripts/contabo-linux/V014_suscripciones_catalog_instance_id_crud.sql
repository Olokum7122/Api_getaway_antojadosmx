-- ============================================================================
-- ATLX GT AntojadosMx — V014: Suscripciones | biz_tenant_catalog_items
--   + instance_id (ancla por licencia/instancia) + SPs CRUD de catálogo
--
-- ALCANCE: SOLO SUSCRIPCIONES (catálogo de Cards). Tiles NO forma parte.
--
-- IMPORTANCIA DE LA TABLA (fuente de verdad del flujo Suscripciones):
--   biz_tenant_catalog_items es la TABLA CRUD BASE de Suscripciones:
--     · FINANZAS        : CREA los items (suscripción = nombre + precio).
--     · OPERACIONES GT  : CONSTRUYE la Card (lee campos de esta tabla y
--                         agrega gobernanza/relación items-operables).
--     · MI CHAMBA SUSCR. : SELECCIONA, asigna fecha inicio, computa fecha fin
--                         y termina de EDITAR los registros (activa/inactiva).
--   Es una tabla CRUD continua: Finanzas define precio, Operaciones construye
--   la Card y le pone gobierno, Mi Chamba SUSCRIPCIONES activa/inactiva la Card.
--   Por eso necesita instance_id: para ligarse a una CUENTA SPONSOR (instancia),
--   no a un tenant genérico. Resolución SIEMPRE por instance_id.
--
-- Cambios:
--   1. Agregar instance_id (nullable) a biz_tenant_catalog_items.
--   2. Poblar instance_id desde sys_instancia cruzando por tenant_id.
--   3. Hacer instance_id NOT NULL.
--   4. Agregar FK a sys_instancia.instance_id.
--   5. SPs CRUD de catálogo (suscripciones) anclados por instance_id.
--
-- NOTA:
--   tenant_id se conserva como metadata administrativa/financiera.
--   El CONTEXTO OPERATIVO es instance_id (licencia de la solución asignada
--   a un Sponsor). Ver Definición Canónica de Instancia (§7 Contrato).
-- ============================================================================

-- ============================================================================
-- Step 1: Agregar instance_id (nullable) a biz_tenant_catalog_items
-- ============================================================================
IF NOT EXISTS (
  SELECT 1 FROM sys.columns
  WHERE object_id = OBJECT_ID('antojados_core.biz_tenant_catalog_items')
    AND name = 'instance_id'
)
BEGIN
  ALTER TABLE antojados_core.biz_tenant_catalog_items
    ADD instance_id NVARCHAR(64) NULL;

  PRINT '[V014] Added instance_id column to biz_tenant_catalog_items';
END
ELSE
  PRINT '[V014] instance_id already exists in biz_tenant_catalog_items';
GO

-- ============================================================================
-- Step 2: Poblar instance_id desde sys_instancia (por tenant_id)
--   Cada tenant_id puede tener múltiples instance_id en sys_instancia.
--   Tomamos la primera instancia sponsor activa como contexto por defecto.
-- ============================================================================
UPDATE ci
SET ci.instance_id = (
  SELECT TOP 1 si.instance_id
  FROM antojados_core.sys_instancia si
  WHERE si.tenant_id = ci.tenant_id
    AND si.instance_type = 'sponsor'
    AND si.status NOT IN ('cancelled', 'deleted')
  ORDER BY si.created_at ASC
)
FROM antojados_core.biz_tenant_catalog_items ci
WHERE ci.instance_id IS NULL;

PRINT '[V014] Populated instance_id in biz_tenant_catalog_items: ' + CAST(@@ROWCOUNT AS NVARCHAR);
GO

-- ============================================================================
-- Step 3: Hacer instance_id NOT NULL después de poblar
-- ============================================================================
ALTER TABLE antojados_core.biz_tenant_catalog_items
  ALTER COLUMN instance_id NVARCHAR(64) NOT NULL;

PRINT '[V014] biz_tenant_catalog_items.instance_id set NOT NULL';
GO

-- ============================================================================
-- Step 4: FK a sys_instancia.instance_id
-- ============================================================================
IF NOT EXISTS (
  SELECT 1 FROM sys.foreign_keys
  WHERE name = 'FK_biz_tenant_catalog_items_sys_instancia'
)
BEGIN
  ALTER TABLE antojados_core.biz_tenant_catalog_items
    ADD CONSTRAINT FK_biz_tenant_catalog_items_sys_instancia
    FOREIGN KEY (instance_id) REFERENCES antojados_core.sys_instancia(instance_id);

  PRINT '[V014] Added FK FK_biz_tenant_catalog_items_sys_instancia';
END
GO

-- ============================================================================
-- ============================================================================
--  SPs CRUD de SUSCRIPCIONES | Catálogo de Cards (biz_tenant_catalog_items)
-- ============================================================================
-- ============================================================================
-- 1. sp_biz_tenant_catalog_item_create
--    FINANZAS crea el item de suscripción (nombre + precio + moneda).
-- ============================================================================
CREATE OR ALTER PROCEDURE antojados_core.sp_biz_tenant_catalog_item_create
    @id NVARCHAR(128),
    @instance_id NVARCHAR(64),
    @tenant_id NVARCHAR(128) = NULL,
    @item_name NVARCHAR(300),
    @description NVARCHAR(400) = NULL,
    @price DECIMAL(19,2),
    @currency NVARCHAR(10),
    @media_asset_ids_json NVARCHAR(MAX) = NULL,
    @tags_json NVARCHAR(MAX) = NULL,
    @category_code NVARCHAR(200) = NULL,
    @status NVARCHAR(60) = 'draft',
    @sort_order INT = 0
AS
BEGIN
    SET NOCOUNT ON;

    INSERT INTO antojados_core.biz_tenant_catalog_items
        (id, instance_id, tenant_id, item_name, description, price, currency,
         media_asset_ids_json, tags_json, category_code, status, sort_order, created_at, updated_at)
    VALUES
        (@id, @instance_id, @tenant_id, @item_name, @description, @price, @currency,
         @media_asset_ids_json, @tags_json, @category_code, @status, @sort_order,
         SYSUTCDATETIME(), SYSUTCDATETIME());

    SELECT id, instance_id, item_name, price, currency, status, created_at
    FROM antojados_core.biz_tenant_catalog_items
    WHERE id = @id;
END;
GO

-- ============================================================================
-- 2. sp_biz_tenant_catalog_item_get
--    Obtener un item del catálogo por id + instance_id.
-- ============================================================================
CREATE OR ALTER PROCEDURE antojados_core.sp_biz_tenant_catalog_item_get
    @id NVARCHAR(128),
    @instance_id NVARCHAR(64)
AS
BEGIN
    SET NOCOUNT ON;

    SELECT id, instance_id, tenant_id, item_name, description, price, currency,
           media_asset_ids_json, tags_json, category_code, status, sort_order,
           created_at, updated_at
    FROM antojados_core.biz_tenant_catalog_items
    WHERE id = @id AND instance_id = @instance_id;
END;
GO

-- ============================================================================
-- 3. sp_biz_tenant_catalog_item_list_by_instance
--    Listar catálogo de Cards por instancia (GT / Mi Chamba). Filtros opcionales.
-- ============================================================================
CREATE OR ALTER PROCEDURE antojados_core.sp_biz_tenant_catalog_item_list_by_instance
    @instance_id NVARCHAR(64),
    @status NVARCHAR(60) = NULL,
    @category_code NVARCHAR(200) = NULL,
    @limit INT = 100,
    @offset INT = 0
AS
BEGIN
    SET NOCOUNT ON;

    SELECT id, instance_id, tenant_id, item_name, description, price, currency,
           media_asset_ids_json, tags_json, category_code, status, sort_order,
           created_at, updated_at
    FROM antojados_core.biz_tenant_catalog_items
    WHERE instance_id = @instance_id
      AND (@status IS NULL OR status = @status)
      AND (@category_code IS NULL OR category_code = @category_code)
    ORDER BY sort_order ASC, created_at DESC
    OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY;

    SELECT COUNT(*) AS total
    FROM antojados_core.biz_tenant_catalog_items
    WHERE instance_id = @instance_id
      AND (@status IS NULL OR status = @status)
      AND (@category_code IS NULL OR category_code = @category_code);
END;
GO

-- ============================================================================
-- 4. sp_biz_tenant_catalog_item_update
--    ACTUALIZAR campos de la Card. Usado por:
--      · FINANZAS      : ajusta precio, descripción, moneda, categoría.
--      · OPERACIONES GT: gobierno de la Card (tags/relación items-operables).
-- ============================================================================
CREATE OR ALTER PROCEDURE antojados_core.sp_biz_tenant_catalog_item_update
    @id NVARCHAR(128),
    @instance_id NVARCHAR(64),
    @item_name NVARCHAR(300) = NULL,
    @description NVARCHAR(400) = NULL,
    @price DECIMAL(19,2) = NULL,
    @currency NVARCHAR(10) = NULL,
    @media_asset_ids_json NVARCHAR(MAX) = NULL,
    @tags_json NVARCHAR(MAX) = NULL,
    @category_code NVARCHAR(200) = NULL,
    @sort_order INT = NULL
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM antojados_core.biz_tenant_catalog_items
                   WHERE id = @id AND instance_id = @instance_id)
    BEGIN
        RAISERROR('Item de catálogo no encontrado para esta instancia', 16, 1);
        RETURN;
    END

    UPDATE antojados_core.biz_tenant_catalog_items
    SET item_name = COALESCE(@item_name, item_name),
        description = COALESCE(@description, description),
        price = COALESCE(@price, price),
        currency = COALESCE(@currency, currency),
        media_asset_ids_json = COALESCE(@media_asset_ids_json, media_asset_ids_json),
        tags_json = COALESCE(@tags_json, tags_json),
        category_code = COALESCE(@category_code, category_code),
        sort_order = COALESCE(@sort_order, sort_order),
        updated_at = SYSUTCDATETIME()
    WHERE id = @id AND instance_id = @instance_id;

    SELECT id, instance_id, item_name, price, currency, status, updated_at
    FROM antojados_core.biz_tenant_catalog_items
    WHERE id = @id;
END;
GO

-- ============================================================================
-- 5. sp_biz_tenant_catalog_item_set_status
--    ACTIVAR/INACTIVAR la Card. Usado por MI CHAMBA SUSCRIPCIONES (edita el
--    registro para poner activa o inactiva la Card) y por GT Operaciones.
-- ============================================================================
CREATE OR ALTER PROCEDURE antojados_core.sp_biz_tenant_catalog_item_set_status
    @id NVARCHAR(128),
    @instance_id NVARCHAR(64),
    @new_status NVARCHAR(60)
AS
BEGIN
    SET NOCOUNT ON;

    IF NOT EXISTS (SELECT 1 FROM antojados_core.biz_tenant_catalog_items
                   WHERE id = @id AND instance_id = @instance_id)
    BEGIN
        RAISERROR('Item de catálogo no encontrado para esta instancia', 16, 1);
        RETURN;
    END

    UPDATE antojados_core.biz_tenant_catalog_items
    SET status = @new_status, updated_at = SYSUTCDATETIME()
    WHERE id = @id AND instance_id = @instance_id;

    SELECT id, instance_id, item_name, status, updated_at
    FROM antojados_core.biz_tenant_catalog_items
    WHERE id = @id;
END;
GO

-- ============================================================================
-- 6. sp_biz_tenant_catalog_item_delete
--    ELIMINAR item del catálogo. Solo se permite en draft/inactive (nunca en
--    published/active si ya está gobierno/suscrito). No opcional: borrado.
-- ============================================================================
CREATE OR ALTER PROCEDURE antojados_core.sp_biz_tenant_catalog_item_delete
    @id NVARCHAR(128),
    @instance_id NVARCHAR(64)
AS
BEGIN
    SET NOCOUNT ON;

    DECLARE @current_status NVARCHAR(60);
    SELECT @current_status = status
    FROM antojados_core.biz_tenant_catalog_items
    WHERE id = @id AND instance_id = @instance_id;

    IF @current_status IS NULL
    BEGIN
        RAISERROR('Item de catálogo no encontrado para esta instancia', 16, 1);
        RETURN;
    END

    IF @current_status IN ('published', 'active')
    BEGIN
        RAISERROR('No se puede eliminar una Card publicada/activa. Desactívela primero. Estado actual: %s', 16, 1, @current_status);
        RETURN;
    END

    DELETE FROM antojados_core.biz_tenant_catalog_items
    WHERE id = @id AND instance_id = @instance_id;

    SELECT @id AS id, 1 AS deleted;
END;
GO

PRINT '[V014] biz_tenant_catalog_items migrada a instance_id + SPs CRUD de catálogo creados.';
