-- Migration number: 0001
-- ========================================
-- ESQUEMA COMPLETO PARA AUTENTICACIÓN Y AUTORIZACIÓN
-- Sistema: Amor de Niño
-- Base de datos: PostgreSQL
-- ========================================
--
-- MIGRADO DE CLOUDFLARE WORKER/D1 A SPRING BOOT + POSTGRESQL
--
-- CAMBIOS PRINCIPALES:
-- 1. ELIMINADAS: Tablas 'sessions' y 'refresh_tokens' (usadas en Cloudflare Worker)
-- 2. AGREGADAS: Tablas 'spring_session' y 'spring_session_attributes' (Spring Session JDBC)
-- 3. AJUSTADA: Tabla 'user' - columnas renombradas para Kotlin:
--    - email → correo
--    - password → contrasena
-- 4. COMPATIBLE: Con WebAuthController.kt y GoogleOAuth2Controller.kt
--
-- AUTENTICACIÓN SOPORTADA:
-- - Login local con correo/contraseña
-- - OAuth2 Client: Google, Facebook, GitHub
-- - Sesiones HTTP persistentes (sobreviven reinicio del servidor)
--
-- ========================================

-- No se requieren extensiones para IDs secuenciales

-- ========================================
-- 1. TABLA DE USUARIOS
-- ========================================

CREATE TABLE IF NOT EXISTS "user" (
    id BIGSERIAL PRIMARY KEY,
    nombre_usuario VARCHAR(100) NOT NULL UNIQUE,
    correo VARCHAR(255) NOT NULL UNIQUE,  -- Cambiado de 'email' a 'correo' para Kotlin
    contrasena VARCHAR(255),  -- Cambiado de 'password' a 'contrasena' para Kotlin - Nullable para usuarios OAuth2
    nombre VARCHAR(100),
    apellido VARCHAR(100),
    dni VARCHAR(20),  -- DNI o documento de identidad
    telefono VARCHAR(20),
    url_avatar VARCHAR(500),
    fecha_nacimiento DATE,
    
    -- Verificación de Email
    correo_verificado BOOLEAN DEFAULT FALSE NOT NULL,
    token_verificacion VARCHAR(255),
    token_verificacion_expira TIMESTAMP,
    
    -- Estado de cuenta (requeridos por Spring Security UserDetails)
    cuenta_no_expirada BOOLEAN DEFAULT TRUE NOT NULL,
    cuenta_no_bloqueada BOOLEAN DEFAULT TRUE NOT NULL,
    credenciales_no_expiradas BOOLEAN DEFAULT TRUE NOT NULL,
    habilitado BOOLEAN DEFAULT TRUE NOT NULL,
    
    -- Seguridad
    bloqueado BOOLEAN DEFAULT FALSE NOT NULL,
    intentos_fallidos INTEGER DEFAULT 0 NOT NULL,
    fecha_bloqueo TIMESTAMP,
    
    -- Auditoría
    ultimo_acceso TIMESTAMP,
    fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
    fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL,
    creado_por VARCHAR(100),
    actualizado_por VARCHAR(100)
);

CREATE INDEX IF NOT EXISTS idx_user_correo ON "user"(correo);
CREATE INDEX IF NOT EXISTS idx_user_nombre_usuario ON "user"(nombre_usuario);
CREATE INDEX IF NOT EXISTS idx_user_habilitado ON "user"(habilitado);
CREATE INDEX IF NOT EXISTS idx_user_correo_verificado ON "user"(correo_verificado);
CREATE INDEX IF NOT EXISTS idx_user_token_verificacion ON "user"(token_verificacion);
CREATE INDEX IF NOT EXISTS idx_user_dni ON "user"(dni);

COMMENT ON TABLE "user" IS 'Usuarios del sistema con soporte para autenticación local y OAuth2 (Google, Facebook, GitHub)';

-- ========================================
-- 2. TABLA DE PROVEEDORES DE AUTENTICACIÓN
-- ========================================
-- Catálogo de proveedores de autenticación disponibles

CREATE TABLE IF NOT EXISTS proveedores (
    id SERIAL PRIMARY KEY,
    nombre VARCHAR(50) NOT NULL UNIQUE,  -- 'LOCAL', 'GOOGLE', 'FACEBOOK', 'GITHUB'
    nombre_mostrar VARCHAR(100) NOT NULL,  -- 'Correo y Contraseña', 'Google', 'Facebook', 'GitHub'
    descripcion TEXT,
    icono VARCHAR(100),  -- Nombre del icono para UI
    color VARCHAR(50),  -- Color asociado al proveedor
    habilitado BOOLEAN DEFAULT TRUE NOT NULL,
    orden INTEGER DEFAULT 0 NOT NULL,  -- Orden de visualización
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_proveedores_nombre ON proveedores(nombre);
CREATE INDEX IF NOT EXISTS idx_proveedores_habilitado ON proveedores(habilitado);

COMMENT ON TABLE proveedores IS 'Catálogo de proveedores de autenticación (LOCAL, GOOGLE, FACEBOOK, GITHUB)';

-- ========================================
-- 3. TABLA PIVOT: USUARIOS - PROVEEDORES
-- ========================================
-- Relación muchos-a-muchos: Un usuario puede tener múltiples proveedores
-- Ejemplo: Usuario registrado con correo (LOCAL) y luego vincula Google

CREATE TABLE IF NOT EXISTS user_proveedores (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    proveedor_id INTEGER NOT NULL,
    id_proveedor_externo VARCHAR(255),  -- ID del usuario en el proveedor OAuth2 (ej: Google ID)
    fecha_vinculacion TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ultimo_uso TIMESTAMPTZ,  -- Última vez que se usó este proveedor para login
    activo BOOLEAN DEFAULT TRUE NOT NULL,  -- Si la vinculación está activa
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
    FOREIGN KEY (proveedor_id) REFERENCES proveedores(id) ON DELETE CASCADE,
    
    UNIQUE(user_id, proveedor_id),  -- Un usuario no puede tener el mismo proveedor duplicado
    UNIQUE(proveedor_id, id_proveedor_externo)  -- Un ID externo solo puede estar vinculado a un usuario
);

CREATE INDEX IF NOT EXISTS idx_user_proveedores_user_id ON user_proveedores(user_id);
CREATE INDEX IF NOT EXISTS idx_user_proveedores_proveedor_id ON user_proveedores(proveedor_id);
CREATE INDEX IF NOT EXISTS idx_user_proveedores_id_externo ON user_proveedores(proveedor_id, id_proveedor_externo);
CREATE INDEX IF NOT EXISTS idx_user_proveedores_activo ON user_proveedores(activo);

COMMENT ON TABLE user_proveedores IS 'Relación muchos-a-muchos entre usuarios y proveedores de autenticación';
COMMENT ON COLUMN user_proveedores.id_proveedor_externo IS 'ID del usuario en el proveedor OAuth2 (ej: Google ID, Facebook ID)';
COMMENT ON COLUMN user_proveedores.ultimo_uso IS 'Última vez que el usuario se autenticó con este proveedor';

-- ========================================
-- 4. TABLA DE ROLES
-- ========================================

CREATE TABLE IF NOT EXISTS roles (
    id SERIAL PRIMARY KEY,
    nombre TEXT NOT NULL UNIQUE,
    nombre_mostrar TEXT NOT NULL, -- Nombre para mostrar en UI
    descripcion TEXT,
    redirect_after_login TEXT DEFAULT '/', -- Ruta de redirección después del login
    redirect_on_access_denied TEXT DEFAULT '/unauthorized', -- Ruta cuando se deniega acceso
    applications_id BIGINT, -- NULL para roles globales; ID de aplicación para roles específicos
    permisos_json JSONB, -- JSON con permisos adicionales
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    priority INTEGER DEFAULT 0 NOT NULL, -- Prioridad del rol (mayor = más importante)
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE roles ADD COLUMN IF NOT EXISTS applications_id BIGINT;

CREATE INDEX IF NOT EXISTS idx_roles_nombre ON roles(nombre);
CREATE INDEX IF NOT EXISTS idx_roles_is_active ON roles(is_active);
CREATE INDEX IF NOT EXISTS idx_roles_priority ON roles(priority);

-- ========================================
-- 5. TABLA DE PERMISOS
-- ========================================

CREATE TABLE IF NOT EXISTS permisos (
    id SERIAL PRIMARY KEY,
    nombre TEXT NOT NULL UNIQUE,
    descripcion TEXT,
    recurso TEXT NOT NULL,
    accion TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    CHECK (accion IN ('CREAR', 'LEER', 'ACTUALIZAR', 'ELIMINAR', 'EJECUTAR'))
);

CREATE INDEX IF NOT EXISTS idx_permisos_recurso ON permisos(recurso);
CREATE INDEX IF NOT EXISTS idx_permisos_accion ON permisos(accion);

-- ========================================
-- 6. TABLA DE RELACIÓN USUARIOS-ROLES
-- ========================================

CREATE TABLE IF NOT EXISTS user_roles (
    user_id BIGINT NOT NULL,
    role_id INTEGER NOT NULL,
    fecha_asignacion TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    PRIMARY KEY (user_id, role_id),
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE
);

-- ========================================
-- 7. TABLA DE RELACIÓN ROLES-PERMISOS
-- ========================================

CREATE TABLE IF NOT EXISTS roles_permisos (
    id_rol INTEGER NOT NULL,
    id_permiso INTEGER NOT NULL,
    fecha_asignacion TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    PRIMARY KEY (id_rol, id_permiso),
    FOREIGN KEY (id_rol) REFERENCES roles(id) ON DELETE CASCADE,
    FOREIGN KEY (id_permiso) REFERENCES permisos(id) ON DELETE CASCADE
);

-- ========================================
-- 8. TABLAS DE SPRING SESSION (REQUERIDAS PARA SPRING BOOT)
-- ========================================
-- CRÍTICO: Spring Session JDBC requiere AMBAS tablas para funcionar
-- Los nombres NO se pueden traducir - deben ser exactamente:
--   - spring_session
--   - spring_session_attributes
-- Sin spring_session_attributes, las sesiones OAuth2 NO funcionarán correctamente
--
-- Estas tablas reemplazan las tablas 'sessions' y 'refresh_tokens' de Cloudflare Worker
-- Spring Security maneja automáticamente:
--   - Creación de sesiones HTTP
--   - Persistencia de SecurityContext
--   - Persistencia de tokens OAuth2 (Google, Facebook, GitHub)
--   - Cookie LUNA_SESSION con el session ID

DROP TABLE IF EXISTS spring_session_attributes CASCADE;
DROP TABLE IF EXISTS spring_session CASCADE;

-- Tabla principal de sesiones (nombre requerido por Spring)
CREATE TABLE spring_session (
    primary_id CHAR(36) NOT NULL,
    session_id CHAR(36) NOT NULL,
    creation_time BIGINT NOT NULL,
    last_access_time BIGINT NOT NULL,
    max_inactive_interval INTEGER NOT NULL,
    expiry_time BIGINT NOT NULL,
    principal_name VARCHAR(100),
    proveedor_id INTEGER DEFAULT 1 NOT NULL,  -- FK a proveedores: 1=LOCAL, 2=GOOGLE, 3=FACEBOOK, 4=GITHUB
    
    -- ========================================
    -- INFORMACIÓN DEL DISPOSITIVO Y NAVEGADOR
    -- ========================================
    device_name VARCHAR(200),  -- Nombre personalizado del dispositivo (ej: "Mi iPhone", "Laptop del trabajo")
    device_type VARCHAR(50),  -- 'DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN'
    device_fingerprint VARCHAR(255),  -- Hash único del dispositivo (opcional, para vincular con user_devices)
    
    -- Sistema Operativo
    os_name VARCHAR(100),  -- Sistema operativo (ej: 'Windows 11', 'iOS 17', 'Android 14', 'macOS Sonoma')
    os_version VARCHAR(50),  -- Versión del SO
    
    -- Navegador
    browser_name VARCHAR(100),  -- Navegador (ej: 'Chrome', 'Safari', 'Firefox', 'Edge')
    browser_version VARCHAR(50),  -- Versión del navegador
    
    -- User Agent completo
    user_agent TEXT,  -- User Agent completo para análisis detallado
    
    -- ========================================
    -- INFORMACIÓN DE RED Y UBICACIÓN
    -- ========================================
    ip_address VARCHAR(45),  -- Dirección IP (IPv4 o IPv6)
    country VARCHAR(100),  -- País detectado por IP (ej: 'Colombia', 'United States')
    country_code VARCHAR(2),  -- Código ISO del país (ej: 'CO', 'US')
    city VARCHAR(100),  -- Ciudad detectada por IP
    region VARCHAR(100),  -- Región/Estado
    timezone VARCHAR(50),  -- Zona horaria (ej: 'America/Bogota')
    latitude DECIMAL(10, 8),  -- Latitud GPS (ej: -12.046374)
    longitude DECIMAL(11, 8),  -- Longitud GPS (ej: -77.042793)
    
    -- ========================================
    -- METADATOS Y SEGURIDAD
    -- ========================================
    is_trusted BOOLEAN DEFAULT FALSE NOT NULL,  -- Dispositivo marcado como confiable
    session_name VARCHAR(200),  -- Nombre personalizado de la sesión (opcional)
    last_activity_description VARCHAR(500),  -- Descripción de la última actividad
    
    -- Fechas adicionales
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,  -- Fecha de creación (timestamp con zona horaria)
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,  -- Última actualización
    
    CONSTRAINT spring_session_pk PRIMARY KEY (primary_id),
    CONSTRAINT spring_session_proveedor_fk FOREIGN KEY (proveedor_id) REFERENCES proveedores(id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX spring_session_ix1 ON spring_session (session_id);
CREATE INDEX spring_session_ix2 ON spring_session (expiry_time);
CREATE INDEX spring_session_ix3 ON spring_session (principal_name);
CREATE INDEX spring_session_ix4 ON spring_session (proveedor_id);
CREATE INDEX spring_session_ix5 ON spring_session (ip_address);
CREATE INDEX spring_session_ix6 ON spring_session (device_type);
CREATE INDEX spring_session_ix7 ON spring_session (browser_name);
CREATE INDEX spring_session_ix8 ON spring_session (country_code);
CREATE INDEX spring_session_ix9 ON spring_session (is_trusted);
CREATE INDEX spring_session_ix10 ON spring_session (device_fingerprint);

COMMENT ON TABLE spring_session IS 'Sesiones HTTP persistentes con información detallada de dispositivo, navegador y ubicación';
COMMENT ON COLUMN spring_session.principal_name IS 'ID del usuario (user.id) que generó la sesión';
COMMENT ON COLUMN spring_session.proveedor_id IS 'ID del proveedor de autenticación usado para crear esta sesión (FK a proveedores)';
COMMENT ON COLUMN spring_session.device_name IS 'Nombre personalizado del dispositivo asignado por el usuario';
COMMENT ON COLUMN spring_session.device_type IS 'Tipo de dispositivo: DESKTOP, MOBILE, TABLET, UNKNOWN';
COMMENT ON COLUMN spring_session.device_fingerprint IS 'Hash único del dispositivo para identificación persistente';
COMMENT ON COLUMN spring_session.user_agent IS 'User Agent completo del navegador para análisis detallado';
COMMENT ON COLUMN spring_session.ip_address IS 'Dirección IP desde donde se creó la sesión (IPv4 o IPv6)';
COMMENT ON COLUMN spring_session.country IS 'País detectado por geolocalización de IP';
COMMENT ON COLUMN spring_session.is_trusted IS 'Indica si el dispositivo ha sido marcado como confiable por el usuario';

-- Tabla de atributos de sesión (REQUERIDA por Spring Session JDBC)
CREATE TABLE spring_session_attributes (
    session_primary_id CHAR(36) NOT NULL,
    attribute_name VARCHAR(200) NOT NULL,
    attribute_bytes BYTEA NOT NULL,
    
    CONSTRAINT spring_session_attributes_pk PRIMARY KEY (session_primary_id, attribute_name),
    CONSTRAINT spring_session_attributes_fk FOREIGN KEY (session_primary_id) 
        REFERENCES spring_session(primary_id) ON DELETE CASCADE
);

CREATE INDEX spring_session_attributes_ix1 ON spring_session_attributes (session_primary_id);

COMMENT ON TABLE spring_session_attributes IS 'Atributos de sesión OAuth2 (tokens, user info, SecurityContext) - CRÍTICA para Spring Session';

-- ========================================
-- 9. TABLA DE INTENTOS DE LOGIN
-- ========================================
-- Auditoría de intentos de login (exitosos y fallidos)

CREATE TABLE IF NOT EXISTS login_attempts (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT,  -- Nullable si el usuario no existe
    correo VARCHAR(255) NOT NULL,  -- Cambiado de 'email' a 'correo' para consistencia
    success BOOLEAN NOT NULL,  -- TRUE = exitoso, FALSE = fallido
    failure_reason TEXT,  -- 'invalid_password', 'account_locked', 'user_not_found', etc.
    ip_address TEXT,
    user_agent TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_login_attempts_user_id ON login_attempts(user_id);
CREATE INDEX IF NOT EXISTS idx_login_attempts_correo ON login_attempts(correo);
CREATE INDEX IF NOT EXISTS idx_login_attempts_created_at ON login_attempts(created_at);
CREATE INDEX IF NOT EXISTS idx_login_attempts_success ON login_attempts(success);

-- ========================================
-- 10. TABLA DE TOKENS DE VERIFICACIÓN DE EMAIL
-- ========================================
-- Historial de tokens de verificación enviados

CREATE TABLE IF NOT EXISTS email_verification_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    used_at TIMESTAMPTZ,
    ip_address TEXT,
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user_id ON email_verification_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_token ON email_verification_tokens(token);
CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_expires_at ON email_verification_tokens(expires_at);

-- ========================================
-- 11. TABLA DE TOKENS DE RECUPERACIÓN DE CONTRASEÑA
-- ========================================

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    used_at TIMESTAMPTZ,
    ip_address TEXT,
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id ON password_reset_tokens(user_id);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_token ON password_reset_tokens(token);
CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_expires_at ON password_reset_tokens(expires_at);

-- ========================================
-- 12. TABLA DE TELÉFONOS DE USUARIO
-- ========================================
-- Permite que un usuario tenga múltiples números de teléfono

CREATE TABLE IF NOT EXISTS user_telefonos (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    telefono VARCHAR(20) NOT NULL,
    tipo VARCHAR(20) DEFAULT 'MOVIL' NOT NULL, -- 'MOVIL', 'FIJO', 'TRABAJO'
    es_principal BOOLEAN DEFAULT FALSE NOT NULL, -- Teléfono principal
    verificado BOOLEAN DEFAULT FALSE NOT NULL,
    notas TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
    CHECK (tipo IN ('MOVIL', 'FIJO', 'TRABAJO', 'OTRO'))
);

CREATE INDEX IF NOT EXISTS idx_user_telefonos_user_id ON user_telefonos(user_id);
CREATE INDEX IF NOT EXISTS idx_user_telefonos_telefono ON user_telefonos(telefono);
CREATE INDEX IF NOT EXISTS idx_user_telefonos_principal ON user_telefonos(user_id, es_principal);

-- ========================================
-- 13. TABLA DE ICONOS
-- ========================================

CREATE TABLE IF NOT EXISTS icons (
    id SERIAL PRIMARY KEY,
    nombre TEXT NOT NULL UNIQUE, -- Ej: tabler-home, tabler-user
    categoria TEXT, -- Ej: navigation, communication, etc.
    tags TEXT, -- Para búsqueda: home,house,inicio
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    usage_count INTEGER DEFAULT 0 NOT NULL, -- Contador de uso
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_icons_nombre ON icons(nombre);
CREATE INDEX IF NOT EXISTS idx_icons_categoria ON icons(categoria);
CREATE INDEX IF NOT EXISTS idx_icons_is_active ON icons(is_active);

-- ========================================
-- 14. TABLA DE ITEMS DE NAVEGACIÓN
-- ========================================

CREATE TABLE IF NOT EXISTS navigation_items (
    id SERIAL PRIMARY KEY,
    title TEXT NOT NULL, -- Título del item
    icon TEXT, -- Icono (ej: 'tabler-home')
    route_path TEXT, -- Ruta (para items sin hijos)
    parent_id INTEGER, -- ID del padre (para items anidados)
    orden INTEGER DEFAULT 0 NOT NULL, -- Orden de aparición
    badge_content TEXT, -- Contenido del badge
    badge_class TEXT, -- Clase CSS del badge
    is_active BOOLEAN DEFAULT TRUE NOT NULL, -- Si está activo
    meta_json JSONB, -- Metadatos adicionales (JSON)
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (parent_id) REFERENCES navigation_items(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_navigation_items_parent_id ON navigation_items(parent_id);
CREATE INDEX IF NOT EXISTS idx_navigation_items_orden ON navigation_items(orden);
CREATE INDEX IF NOT EXISTS idx_navigation_items_is_active ON navigation_items(is_active);
CREATE INDEX IF NOT EXISTS idx_navigation_items_route_path ON navigation_items(route_path);

-- ========================================
-- 15. TABLA PIVOT: NAVEGACIÓN - ROLES
-- ========================================

CREATE TABLE IF NOT EXISTS navigation_role (
    id SERIAL PRIMARY KEY,
    navigation_item_id INTEGER NOT NULL,
    role_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (navigation_item_id) REFERENCES navigation_items(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    
    UNIQUE(navigation_item_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_navigation_role_navigation_item_id ON navigation_role(navigation_item_id);
CREATE INDEX IF NOT EXISTS idx_navigation_role_role_id ON navigation_role(role_id);

-- ========================================
-- 16. TABLA DE PERMISOS DE RUTAS
-- ========================================

CREATE TABLE IF NOT EXISTS route_permissions (
    id SERIAL PRIMARY KEY,
    path TEXT NOT NULL UNIQUE, -- Ruta única (ej: /roles, /users)
    nombre TEXT, -- Nombre descriptivo
    component TEXT, -- Componente (ej: pages/roles.tsx)
    descripcion TEXT, -- Descripción de la ruta
    is_active BOOLEAN DEFAULT TRUE NOT NULL, -- Si está activa
    meta_json JSONB, -- Metadatos adicionales (JSON)
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_route_permissions_path ON route_permissions(path);
CREATE INDEX IF NOT EXISTS idx_route_permissions_is_active ON route_permissions(is_active);

-- ========================================
-- 17. TABLA PIVOT: RUTAS - ROLES
-- ========================================

CREATE TABLE IF NOT EXISTS route_role (
    id SERIAL PRIMARY KEY,
    route_permission_id INTEGER NOT NULL,
    role_id INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (route_permission_id) REFERENCES route_permissions(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES roles(id) ON DELETE CASCADE,
    
    UNIQUE(route_permission_id, role_id)
);

CREATE INDEX IF NOT EXISTS idx_route_role_route_permission_id ON route_role(route_permission_id);
CREATE INDEX IF NOT EXISTS idx_route_role_role_id ON route_role(role_id);

-- ========================================
-- 18. DATOS INICIALES: PROVEEDORES
-- ========================================

INSERT INTO proveedores (id, nombre, nombre_mostrar, descripcion, icono, color, habilitado, orden) VALUES
(1, 'LOCAL', 'Correo y Contraseña', 'Autenticación local con correo electrónico y contraseña', 'tabler-mail', '#6366F1', TRUE, 1),
(2, 'GOOGLE', 'Google', 'Autenticación con cuenta de Google', 'tabler-brand-google', '#EA4335', TRUE, 2),
(3, 'FACEBOOK', 'Facebook', 'Autenticación con cuenta de Facebook', 'tabler-brand-facebook', '#1877F2', TRUE, 3),
(4, 'GITHUB', 'GitHub', 'Autenticación con cuenta de GitHub', 'tabler-brand-github', '#181717', TRUE, 4)
ON CONFLICT (id) DO UPDATE SET 
    nombre = EXCLUDED.nombre, 
    nombre_mostrar = EXCLUDED.nombre_mostrar, 
    descripcion = EXCLUDED.descripcion, 
    icono = EXCLUDED.icono, 
    color = EXCLUDED.color, 
    habilitado = EXCLUDED.habilitado, 
    orden = EXCLUDED.orden;

-- ========================================
-- 19. DATOS INICIALES: ROLES
-- ========================================

-- Roles iniciales
INSERT INTO roles (id, nombre, nombre_mostrar, descripcion, redirect_after_login, priority, is_active) VALUES
(1, 'ROLE_ADMIN', 'Administrador', 'Administrador del sistema con acceso completo', '/dashboard', 100, TRUE),
(2, 'ROLE_USER', 'Usuario', 'Usuario estándar del sistema', '/home', 10, TRUE),
(3, 'ROLE_MODERATOR', 'Moderador', 'Moderador con permisos intermedios', '/dashboard', 50, TRUE)
ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, nombre_mostrar = EXCLUDED.nombre_mostrar, descripcion = EXCLUDED.descripcion, redirect_after_login = EXCLUDED.redirect_after_login, priority = EXCLUDED.priority, is_active = EXCLUDED.is_active;

-- Permisos iniciales
INSERT INTO permisos (id, nombre, descripcion, recurso, accion) VALUES
(1, 'USUARIOS_LEER', 'Leer información de usuarios', 'USUARIOS', 'LEER'),
(2, 'USUARIOS_CREAR', 'Crear nuevos usuarios', 'USUARIOS', 'CREAR'),
(3, 'USUARIOS_ACTUALIZAR', 'Actualizar usuarios existentes', 'USUARIOS', 'ACTUALIZAR'),
(4, 'USUARIOS_ELIMINAR', 'Eliminar usuarios', 'USUARIOS', 'ELIMINAR'),
(5, 'ROLES_LEER', 'Leer roles del sistema', 'ROLES', 'LEER'),
(6, 'ROLES_CREAR', 'Crear nuevos roles', 'ROLES', 'CREAR'),
(7, 'ROLES_ACTUALIZAR', 'Actualizar roles existentes', 'ROLES', 'ACTUALIZAR'),
(8, 'ROLES_ELIMINAR', 'Eliminar roles', 'ROLES', 'ELIMINAR'),
(9, 'DASHBOARD_LEER', 'Acceso al dashboard', 'DASHBOARD', 'LEER')
ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, descripcion = EXCLUDED.descripcion, recurso = EXCLUDED.recurso, accion = EXCLUDED.accion;

-- Asignar todos los permisos a ADMIN
INSERT INTO roles_permisos (id_rol, id_permiso)
SELECT 1, id FROM permisos
ON CONFLICT DO NOTHING;

-- Asignar permisos básicos a USER
INSERT INTO roles_permisos (id_rol, id_permiso) VALUES
(2, 1),  -- USUARIOS_LEER
(2, 5),  -- ROLES_LEER
(2, 9)  -- DASHBOARD_LEER
ON CONFLICT DO NOTHING;

-- Asignar permisos intermedios a MODERATOR
INSERT INTO roles_permisos (id_rol, id_permiso) VALUES
(3, 1),  -- USUARIOS_LEER
(3, 3),  -- USUARIOS_ACTUALIZAR
(3, 5),  -- ROLES_LEER
(3, 9)  -- DASHBOARD_LEER
ON CONFLICT DO NOTHING;

-- ========================================
-- 20. DATOS INICIALES: ICONOS
-- ========================================

INSERT INTO icons (id, nombre, categoria, tags, is_active) VALUES
(1, 'tabler-home', 'navigation', 'home,house,inicio,principal', TRUE),
(2, 'tabler-user', 'user', 'user,usuario,perfil,profile', TRUE),
(3, 'tabler-users', 'user', 'users,usuarios,personas,people', TRUE),
(4, 'tabler-settings', 'system', 'settings,configuracion,ajustes', TRUE),
(5, 'tabler-shield', 'security', 'shield,seguridad,security,roles', TRUE),
(6, 'tabler-dashboard', 'navigation', 'dashboard,panel,tablero', TRUE),
(7, 'tabler-file', 'document', 'file,archivo,documento,document', TRUE),
(8, 'tabler-chart-bar', 'analytics', 'chart,grafico,estadisticas,stats', TRUE),
(9, 'tabler-lock', 'security', 'lock,candado,seguridad,security', TRUE),
(10, 'tabler-key', 'security', 'key,llave,acceso,access', TRUE),
(11, 'tabler-route', 'navigation', 'route,ruta,path,camino', TRUE),
(12, 'tabler-menu', 'navigation', 'menu,navegacion,navigation', TRUE),
(13, 'tabler-info-circle', 'information', 'info,informacion,information,ayuda', TRUE),
(14, 'tabler-help', 'information', 'help,ayuda,soporte,support', TRUE),
(15, 'tabler-logout', 'action', 'logout,salir,exit,cerrar', TRUE)
ON CONFLICT (id) DO UPDATE SET nombre = EXCLUDED.nombre, categoria = EXCLUDED.categoria, tags = EXCLUDED.tags, is_active = EXCLUDED.is_active;
-- ========================================
-- 21. DATOS INICIALES: RUTAS Y PERMISOS
-- ========================================

-- Rutas públicas (accesibles sin autenticación)
INSERT INTO route_permissions (id, path, nombre, component, descripcion, is_active) VALUES
(1, '/login', 'Login', 'app/login/page.tsx', 'Página de inicio de sesión', TRUE),
(2, '/register', 'Registro', 'app/register/page.tsx', 'Página de registro de usuarios', TRUE),
(3, '/forgot-password', 'Recuperar Contraseña', 'app/forgot-password/page.tsx', 'Recuperación de contraseña', TRUE)
ON CONFLICT (id) DO UPDATE SET path = EXCLUDED.path, nombre = EXCLUDED.nombre, component = EXCLUDED.component, descripcion = EXCLUDED.descripcion, is_active = EXCLUDED.is_active;

-- Rutas comunes (accesibles para todos los usuarios autenticados)
INSERT INTO route_permissions (id, path, nombre, component, descripcion, is_active) VALUES
(4, '/home', 'Inicio', 'app/(dashboard)/home/page.tsx', 'Página de inicio', TRUE),
(5, '/profile', 'Perfil', 'app/profile/page.tsx', 'Perfil de usuario', TRUE),
(6, '/about', 'Acerca de', 'app/(dashboard)/about/page.tsx', 'Información del sistema', TRUE)
ON CONFLICT (id) DO UPDATE SET path = EXCLUDED.path, nombre = EXCLUDED.nombre, component = EXCLUDED.component, descripcion = EXCLUDED.descripcion, is_active = EXCLUDED.is_active;

-- Rutas administrativas (solo ADMIN)
INSERT INTO route_permissions (id, path, nombre, component, descripcion, is_active) VALUES
(7, '/dashboard', 'Dashboard', 'app/(dashboard)/page.tsx', 'Panel de administración', TRUE),
(8, '/users', 'Usuarios', 'app/(dashboard)/users/page.tsx', 'Gestión de usuarios', TRUE),
(9, '/roles', 'Roles', 'app/(dashboard)/roles/page.tsx', 'Gestión de roles', TRUE),
(10, '/permissions', 'Permisos', 'app/permissions/page.tsx', 'Gestión de permisos', TRUE),
(11, '/navigation', 'Navegación', 'app/(dashboard)/navigation/page.tsx', 'Gestión de menú de navegación', TRUE),
(12, '/routes', 'Rutas', 'app/(dashboard)/routes/page.tsx', 'Gestión de rutas y permisos', TRUE),
(13, '/settings/login-preferences', 'Preferencias de Login', 'app/(dashboard)/settings/login-preferences/page.tsx', 'Configuración de preferencias de login', TRUE)
ON CONFLICT (id) DO UPDATE SET path = EXCLUDED.path, nombre = EXCLUDED.nombre, component = EXCLUDED.component, descripcion = EXCLUDED.descripcion, is_active = EXCLUDED.is_active;

-- Asignar rutas comunes a todos los roles
INSERT INTO route_role (route_permission_id, role_id) VALUES
(4, 1), (4, 2), (4, 3),  -- /home
(5, 1), (5, 2), (5, 3),  -- /profile
(6, 1), (6, 2), (6, 3)   -- /about
ON CONFLICT DO NOTHING;

-- Asignar rutas administrativas solo a ADMIN
INSERT INTO route_role (route_permission_id, role_id) VALUES
(7, 1), (8, 1), (9, 1), (10, 1), (11, 1), (12, 1), (13, 1)
ON CONFLICT DO NOTHING;

-- Asignar dashboard y usuarios a MODERATOR
INSERT INTO route_role (route_permission_id, role_id) VALUES
(7, 3), (8, 3)
ON CONFLICT DO NOTHING;

-- ========================================
-- 22. DATOS INICIALES: NAVEGACIÓN
-- ========================================

-- Items de navegación principales (nivel 1)
INSERT INTO navigation_items (id, title, icon, route_path, parent_id, orden, is_active) VALUES
(1, 'Inicio', 'tabler-home', '/home', NULL, 1, TRUE),
(2, 'Dashboard', 'tabler-dashboard', '/dashboard', NULL, 2, TRUE),
(3, 'Administración', 'tabler-settings', NULL, NULL, 3, TRUE),
(4, 'Acerca de', 'tabler-info-circle', '/about', NULL, 4, TRUE)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, icon = EXCLUDED.icon, route_path = EXCLUDED.route_path, parent_id = EXCLUDED.parent_id, orden = EXCLUDED.orden, is_active = EXCLUDED.is_active;

-- Items de navegación hijos (nivel 2) - bajo "Administración"
INSERT INTO navigation_items (id, title, icon, route_path, parent_id, orden, is_active) VALUES
(5, 'Usuarios', 'tabler-users', '/users', 3, 1, TRUE),
(6, 'Roles', 'tabler-shield', '/roles', 3, 2, TRUE),
(7, 'Permisos', 'tabler-lock', '/permissions', 3, 3, TRUE),
(8, 'Rutas', 'tabler-route', '/routes', 3, 4, TRUE),
(9, 'Navegación', 'tabler-layout-navbar', '/navigation', 3, 5, TRUE),
(10, 'Configuración', 'tabler-settings-cog', '/settings', 3, 6, TRUE)
ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, icon = EXCLUDED.icon, route_path = EXCLUDED.route_path, parent_id = EXCLUDED.parent_id, orden = EXCLUDED.orden, is_active = EXCLUDED.is_active;

-- Asignar navegación a roles

-- Inicio - todos los roles
INSERT INTO navigation_role (navigation_item_id, role_id) VALUES
(1, 1), (1, 2), (1, 3)
ON CONFLICT DO NOTHING;

-- Dashboard - ADMIN y MODERATOR
INSERT INTO navigation_role (navigation_item_id, role_id) VALUES
(2, 1), (2, 3)
ON CONFLICT DO NOTHING;

-- Administración y sus hijos - solo ADMIN
INSERT INTO navigation_role (navigation_item_id, role_id) VALUES
(3, 1), (5, 1), (6, 1), (7, 1), (8, 1), (9, 1), (10, 1)
ON CONFLICT DO NOTHING;

-- Usuarios también para MODERATOR
INSERT INTO navigation_role (navigation_item_id, role_id) VALUES
(5, 3)
ON CONFLICT DO NOTHING;

-- Acerca de - todos los roles
INSERT INTO navigation_role (navigation_item_id, role_id) VALUES
(4, 1), (4, 2), (4, 3)
ON CONFLICT DO NOTHING;

-- ========================================
-- 23. TABLA DE DISPOSITIVOS REGISTRADOS
-- ========================================
-- Gestiona los dispositivos donde los usuarios han iniciado sesión
-- Cada dispositivo se identifica por un fingerprint único generado en el cliente

CREATE TABLE IF NOT EXISTS user_devices (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    
    -- Identificación del dispositivo
    device_fingerprint VARCHAR(255) NOT NULL,  -- Hash único del dispositivo (generado en cliente)
    device_name VARCHAR(200),  -- Nombre personalizado por el usuario (ej: "Mi iPhone", "Laptop del trabajo")
    
    -- Información técnica del dispositivo
    device_type VARCHAR(50),  -- 'DESKTOP', 'MOBILE', 'TABLET', 'UNKNOWN'
    os_name VARCHAR(100),  -- Sistema operativo (ej: 'Windows 11', 'iOS 17', 'Android 14')
    os_version VARCHAR(50),
    browser_name VARCHAR(100),  -- Navegador (ej: 'Chrome', 'Safari', 'Firefox')
    browser_version VARCHAR(50),
    
    -- Información de red y ubicación
    ip_address VARCHAR(45),  -- IPv4 o IPv6
    country VARCHAR(100),  -- País detectado por IP
    city VARCHAR(100),  -- Ciudad detectada por IP
    region VARCHAR(100),  -- Región/Estado
    timezone VARCHAR(50),  -- Zona horaria (ej: 'America/Bogota')
    latitude DECIMAL(10, 8),  -- Latitud GPS (ej: -12.046374)
    longitude DECIMAL(11, 8),  -- Longitud GPS (ej: -77.042793)
    
    -- User Agent completo
    user_agent TEXT,
    
    -- Estado del dispositivo
    is_trusted BOOLEAN DEFAULT FALSE NOT NULL,  -- Dispositivo marcado como confiable por el usuario
    is_active BOOLEAN DEFAULT TRUE NOT NULL,  -- Si el dispositivo está activo
    is_current BOOLEAN DEFAULT FALSE NOT NULL,  -- Si es el dispositivo actual de la sesión
    
    -- Fechas
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,  -- Primera vez que se vio este dispositivo
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,  -- Última vez que se usó
    last_login_at TIMESTAMPTZ,  -- Último login exitoso desde este dispositivo
    trusted_at TIMESTAMPTZ,  -- Fecha en que se marcó como confiable
    
    -- Auditoría
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
    
    -- Un usuario no puede tener el mismo fingerprint duplicado
    UNIQUE(user_id, device_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_user_devices_user_id ON user_devices(user_id);
CREATE INDEX IF NOT EXISTS idx_user_devices_fingerprint ON user_devices(device_fingerprint);
CREATE INDEX IF NOT EXISTS idx_user_devices_is_trusted ON user_devices(user_id, is_trusted);
CREATE INDEX IF NOT EXISTS idx_user_devices_is_active ON user_devices(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_user_devices_last_seen ON user_devices(last_seen_at);

COMMENT ON TABLE user_devices IS 'Dispositivos registrados donde los usuarios han iniciado sesión';
COMMENT ON COLUMN user_devices.device_fingerprint IS 'Hash único del dispositivo generado en el cliente (browser fingerprint)';
COMMENT ON COLUMN user_devices.is_trusted IS 'Dispositivos confiables no se eliminan por inactividad y no generan alertas';
COMMENT ON COLUMN user_devices.is_current IS 'Indica si este es el dispositivo de la sesión actual';

-- ========================================
-- 24. TABLA DE ALERTAS DE SEGURIDAD POR DISPOSITIVOS
-- ========================================
-- Registra alertas cuando se detecta un nuevo dispositivo o actividad sospechosa

CREATE TABLE IF NOT EXISTS device_alerts (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    device_id BIGINT,  -- Nullable si el dispositivo fue eliminado
    
    -- Tipo de alerta
    alert_type VARCHAR(50) NOT NULL,  -- 'NEW_DEVICE', 'NEW_LOCATION', 'SUSPICIOUS_ACTIVITY', 'DEVICE_CHANGED'
    severity VARCHAR(20) DEFAULT 'MEDIUM' NOT NULL,  -- 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'
    
    -- Detalles de la alerta
    title VARCHAR(200) NOT NULL,
    message TEXT NOT NULL,
    details_json JSONB,  -- Información adicional en formato JSON
    
    -- Estado de la alerta
    is_read BOOLEAN DEFAULT FALSE NOT NULL,
    is_dismissed BOOLEAN DEFAULT FALSE NOT NULL,
    
    -- Información del evento
    ip_address VARCHAR(45),
    location VARCHAR(200),  -- Ciudad, País
    user_agent TEXT,
    
    -- Acción tomada
    action_taken VARCHAR(100),  -- 'EMAIL_SENT', 'SMS_SENT', 'ACCOUNT_LOCKED', 'NONE'
    action_taken_at TIMESTAMPTZ,
    
    -- Fechas
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    read_at TIMESTAMPTZ,
    dismissed_at TIMESTAMPTZ,
    
    FOREIGN KEY (user_id) REFERENCES "user"(id) ON DELETE CASCADE,
    FOREIGN KEY (device_id) REFERENCES user_devices(id) ON DELETE SET NULL,
    
    CHECK (alert_type IN ('NEW_DEVICE', 'NEW_LOCATION', 'SUSPICIOUS_ACTIVITY', 'DEVICE_CHANGED', 'MULTIPLE_FAILED_ATTEMPTS')),
    CHECK (severity IN ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL'))
);

CREATE INDEX IF NOT EXISTS idx_device_alerts_user_id ON device_alerts(user_id);
CREATE INDEX IF NOT EXISTS idx_device_alerts_device_id ON device_alerts(device_id);
CREATE INDEX IF NOT EXISTS idx_device_alerts_type ON device_alerts(alert_type);
CREATE INDEX IF NOT EXISTS idx_device_alerts_severity ON device_alerts(severity);
CREATE INDEX IF NOT EXISTS idx_device_alerts_is_read ON device_alerts(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_device_alerts_created_at ON device_alerts(created_at);

COMMENT ON TABLE device_alerts IS 'Alertas de seguridad relacionadas con dispositivos y actividad sospechosa';
COMMENT ON COLUMN device_alerts.alert_type IS 'Tipo de alerta: NEW_DEVICE, NEW_LOCATION, SUSPICIOUS_ACTIVITY, etc.';
COMMENT ON COLUMN device_alerts.action_taken IS 'Acción automática tomada: EMAIL_SENT, SMS_SENT, ACCOUNT_LOCKED, etc.';

-- ========================================
-- 25. TABLA DE RELACIÓN DISPOSITIVOS-SESIONES
-- ========================================
-- Relaciona las sesiones de Spring con los dispositivos registrados

CREATE TABLE IF NOT EXISTS device_sessions (
    id BIGSERIAL PRIMARY KEY,
    device_id BIGINT NOT NULL,
    session_id CHAR(36) NOT NULL,  -- FK a spring_session.session_id
    
    -- Información de la sesión
    ip_address VARCHAR(45),
    location VARCHAR(200),
    
    -- Estado
    is_active BOOLEAN DEFAULT TRUE NOT NULL,
    
    -- Fechas
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_activity_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ended_at TIMESTAMPTZ,
    
    FOREIGN KEY (device_id) REFERENCES user_devices(id) ON DELETE CASCADE,
    
    UNIQUE(session_id)  -- Una sesión solo puede estar asociada a un dispositivo
);

CREATE INDEX IF NOT EXISTS idx_device_sessions_device_id ON device_sessions(device_id);
CREATE INDEX IF NOT EXISTS idx_device_sessions_session_id ON device_sessions(session_id);
CREATE INDEX IF NOT EXISTS idx_device_sessions_is_active ON device_sessions(device_id, is_active);
CREATE INDEX IF NOT EXISTS idx_device_sessions_last_activity ON device_sessions(last_activity_at);

COMMENT ON TABLE device_sessions IS 'Relación entre dispositivos registrados y sesiones activas de Spring';
COMMENT ON COLUMN device_sessions.session_id IS 'ID de la sesión en spring_session.session_id';

-- ========================================
-- 26. FUNCIÓN: LIMPIAR DISPOSITIVOS INACTIVOS
-- ========================================
-- Función para eliminar automáticamente dispositivos no confiables que no se han usado en X días

CREATE OR REPLACE FUNCTION cleanup_inactive_devices(days_inactive INTEGER DEFAULT 90)
RETURNS TABLE(deleted_count BIGINT) AS $$
BEGIN
    -- Solo eliminar dispositivos NO confiables que no se han usado en X días
    WITH deleted AS (
        DELETE FROM user_devices
        WHERE is_trusted = FALSE
          AND is_active = TRUE
          AND last_seen_at < (CURRENT_TIMESTAMP - (days_inactive || ' days')::INTERVAL)
        RETURNING id
    )
    SELECT COUNT(*)::BIGINT FROM deleted INTO deleted_count;
    
    RETURN QUERY SELECT deleted_count;
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION cleanup_inactive_devices IS 'Elimina dispositivos no confiables inactivos por más de X días (default: 90)';

-- ========================================
-- 27. FUNCIÓN: DETECTAR NUEVO DISPOSITIVO
-- ========================================
-- Función que se ejecuta al hacer login para detectar si es un dispositivo nuevo

CREATE OR REPLACE FUNCTION detect_new_device(
    p_user_id BIGINT,
    p_device_fingerprint VARCHAR(255),
    p_ip_address VARCHAR(45),
    p_user_agent TEXT,
    p_device_info JSONB DEFAULT '{}'::JSONB
)
RETURNS TABLE(
    device_id BIGINT,
    is_new_device BOOLEAN,
    is_trusted BOOLEAN,
    alert_created BOOLEAN
) AS $$
DECLARE
    v_device_id BIGINT;
    v_is_new BOOLEAN := FALSE;
    v_is_trusted BOOLEAN := FALSE;
    v_alert_id BIGINT;
    v_device_name VARCHAR(200);
    v_device_type VARCHAR(50);
    v_os_name VARCHAR(100);
    v_browser_name VARCHAR(100);
BEGIN
    -- Extraer información del JSON
    v_device_name := p_device_info->>'device_name';
    v_device_type := COALESCE(p_device_info->>'device_type', 'UNKNOWN');
    v_os_name := p_device_info->>'os_name';
    v_browser_name := p_device_info->>'browser_name';
    
    -- Buscar si el dispositivo ya existe
    SELECT id, is_trusted INTO v_device_id, v_is_trusted
    FROM user_devices
    WHERE user_id = p_user_id
      AND device_fingerprint = p_device_fingerprint;
    
    IF v_device_id IS NULL THEN
        -- Dispositivo nuevo - insertar
        v_is_new := TRUE;
        
        INSERT INTO user_devices (
            user_id,
            device_fingerprint,
            device_name,
            device_type,
            os_name,
            os_version,
            browser_name,
            browser_version,
            ip_address,
            user_agent,
            is_trusted,
            is_active,
            first_seen_at,
            last_seen_at,
            last_login_at
        ) VALUES (
            p_user_id,
            p_device_fingerprint,
            v_device_name,
            v_device_type,
            v_os_name,
            p_device_info->>'os_version',
            v_browser_name,
            p_device_info->>'browser_version',
            p_ip_address,
            p_user_agent,
            FALSE,  -- Nuevos dispositivos no son confiables por defecto
            TRUE,
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP,
            CURRENT_TIMESTAMP
        ) RETURNING id INTO v_device_id;
        
        -- Crear alerta de nuevo dispositivo
        INSERT INTO device_alerts (
            user_id,
            device_id,
            alert_type,
            severity,
            title,
            message,
            details_json,
            ip_address,
            location,
            user_agent,
            action_taken,
            action_taken_at
        ) VALUES (
            p_user_id,
            v_device_id,
            'NEW_DEVICE',
            'MEDIUM',
            'Nuevo dispositivo detectado',
            'Se ha detectado un inicio de sesión desde un nuevo dispositivo: ' || COALESCE(v_device_name, v_device_type || ' - ' || v_browser_name),
            jsonb_build_object(
                'device_type', v_device_type,
                'os_name', v_os_name,
                'browser_name', v_browser_name,
                'ip_address', p_ip_address
            ),
            p_ip_address,
            p_device_info->>'location',
            p_user_agent,
            'EMAIL_SENT',  -- Se debería enviar un email
            CURRENT_TIMESTAMP
        ) RETURNING id INTO v_alert_id;
        
    ELSE
        -- Dispositivo existente - actualizar última actividad
        UPDATE user_devices
        SET last_seen_at = CURRENT_TIMESTAMP,
            last_login_at = CURRENT_TIMESTAMP,
            ip_address = p_ip_address,
            is_active = TRUE,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = v_device_id;
    END IF;
    
    -- Retornar resultado
    RETURN QUERY SELECT 
        v_device_id,
        v_is_new,
        v_is_trusted,
        (v_alert_id IS NOT NULL);
END;
$$ LANGUAGE plpgsql;

COMMENT ON FUNCTION detect_new_device IS 'Detecta si es un dispositivo nuevo al hacer login y crea alertas si es necesario';

-- ========================================
-- 28. TRIGGER: ACTUALIZAR TIMESTAMP DE DISPOSITIVOS
-- ========================================

CREATE OR REPLACE FUNCTION update_device_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_update_device_timestamp
    BEFORE UPDATE ON user_devices
    FOR EACH ROW
    EXECUTE FUNCTION update_device_timestamp();

COMMENT ON FUNCTION update_device_timestamp IS 'Actualiza automáticamente el campo updated_at en user_devices';

-- ========================================
-- 29. RESETEAR SECUENCIAS DE AUTO-INCREMENTO
-- ========================================
-- Sincronizar las secuencias con los valores máximos actuales
-- para evitar conflictos de clave primaria en futuros INSERT

SELECT setval('proveedores_id_seq', (SELECT COALESCE(MAX(id), 1) FROM proveedores), true);
SELECT setval('roles_id_seq', (SELECT COALESCE(MAX(id), 1) FROM roles), true);
SELECT setval('permisos_id_seq', (SELECT COALESCE(MAX(id), 1) FROM permisos), true);
SELECT setval('icons_id_seq', (SELECT COALESCE(MAX(id), 1) FROM icons), true);
SELECT setval('route_permissions_id_seq', (SELECT COALESCE(MAX(id), 1) FROM route_permissions), true);
SELECT setval('navigation_items_id_seq', (SELECT COALESCE(MAX(id), 1) FROM navigation_items), true);

-- ========================================
-- SCRIPT COMPLETADO
-- ========================================
-- NUEVA ARQUITECTURA DE PROVEEDORES:
--    - Un usuario puede tener MÚLTIPLES proveedores (LOCAL, GOOGLE, FACEBOOK, GITHUB)
--    - Ejemplo: Registrarse con correo (LOCAL) y luego vincular Google
--    - Tabla 'proveedores': Catálogo de proveedores disponibles
--    - Tabla 'user_proveedores': Relación muchos-a-muchos usuarios ↔ proveedores
--
-- GESTIÓN DE DISPOSITIVOS REGISTRADOS:
--    - Tabla 'user_devices': Dispositivos donde el usuario ha iniciado sesión
--    - Tabla 'device_alerts': Alertas de seguridad por nuevos dispositivos o actividad sospechosa
--    - Tabla 'device_sessions': Relación entre dispositivos y sesiones activas de Spring
--    - Función 'detect_new_device()': Detecta automáticamente nuevos dispositivos al login
--    - Función 'cleanup_inactive_devices()': Limpia dispositivos no confiables inactivos
--    - Dispositivos confiables: No se eliminan por inactividad y no generan alertas
--    - Dispositivos nuevos: Generan alertas automáticas de seguridad
--
-- CARACTERÍSTICAS DE SEGURIDAD:
--    - Detección automática de nuevos dispositivos mediante fingerprint
--    - Alertas por email cuando se detecta un nuevo dispositivo
--    - Gestión de dispositivos confiables (no se eliminan automáticamente)
--    - Limpieza automática de dispositivos no confiables inactivos (90 días)
--    - Auditoría completa de intentos de login y actividad por dispositivo
--
-- Los roles ROLE_ADMIN, ROLE_USER y ROLE_MODERATOR están configurados
-- Ejecuta este script completo en PostgreSQL para inicializar la base de datos
