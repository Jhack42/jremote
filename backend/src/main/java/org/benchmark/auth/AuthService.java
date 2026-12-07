package org.benchmark.auth;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.transaction.Transactional;
import org.mindrot.jbcrypt.BCrypt;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

@ApplicationScoped
public class AuthService {
    private static final int MAX_FAILED_ATTEMPTS = 5;
    private static final Duration WEB_TOKEN_TTL = Duration.ofDays(7);
    private static final Duration MOBILE_TOKEN_TTL = Duration.ofDays(7);
    private static final Duration MOBILE_GOOGLE_TOKEN_TTL = Duration.ofDays(30);

    @Inject
    EntityManager entityManager;

    @Inject
    AuthTokenService tokenService;

    public record LoginResult(UserAccount user, List<String> roles, String token) {
    }

    private record AuthenticatedUser(UserAccount user, List<String> roles) {
    }

    public record RegistrationResult(boolean created, String message, Map<String, String> errors, String verificationToken) {
    }

    public record ResetRequestResult(String token, String error) {
    }

    @Transactional
    public LoginResult login(String email, String password, boolean mobile) {
        AuthenticatedUser authenticated = authenticateCredentials(email, password);
        return new LoginResult(authenticated.user(), authenticated.roles(),
                createSession(authenticated.user(), authenticated.roles(),
                        mobile ? MOBILE_TOKEN_TTL : WEB_TOKEN_TTL));
    }

    @Transactional
    public LoginResult loginWeb(String email, String password) {
        AuthenticatedUser authenticated = authenticateCredentials(email, password);
        return new LoginResult(authenticated.user(), authenticated.roles(),
                createWebSession(authenticated.user()));
    }

    private AuthenticatedUser authenticateCredentials(String email, String password) {
        if (email == null || email.isBlank()) {
            throw new AuthException(400, "Email requerido");
        }
        if (password == null || password.isBlank()) {
            throw new AuthException(400, "Contraseña requerida");
        }

        UserAccount user = findByEmail(email.trim().toLowerCase());
        if (user == null || user.passwordHash == null || !matchesPassword(password, user.passwordHash)) {
            if (user != null) {
                user.failedAttempts++;
                if (user.failedAttempts >= MAX_FAILED_ATTEMPTS) {
                    user.blocked = true;
                    user.blockedAt = LocalDateTime.now();
                }
                entityManager.merge(user);
            }
            String message = user == null ? "Credenciales inválidas"
                    : user.blocked ? "Cuenta bloqueada por múltiples intentos fallidos"
                    : "Credenciales inválidas. Intentos restantes: " + (MAX_FAILED_ATTEMPTS - user.failedAttempts);
            throw new AuthException(401, message);
        }
        if (!user.enabled) {
            throw new AuthException(403, "Cuenta deshabilitada");
        }
        if (user.blocked) {
            throw new AuthException(403, "Cuenta bloqueada por múltiples intentos fallidos. Contacta al administrador.");
        }
        if (!user.emailVerified) {
            throw new AuthException(403, "Por favor verifica tu correo electrónico antes de iniciar sesión", user);
        }

        user.failedAttempts = 0;
        user.lastAccessAt = LocalDateTime.now();
        entityManager.merge(user);
        touchProvider(user.id, "LOCAL");
        List<String> roles = rolesFor(user.id);
        return new AuthenticatedUser(user, roles);
    }

    @Transactional
    public RegistrationResult register(String username, String email, String password, boolean termsAccepted) {
        Map<String, String> errors = validateRegistration(username, email, password, termsAccepted);
        if (!errors.isEmpty()) {
            return new RegistrationResult(false, "Datos de registro inválidos", errors, null);
        }
        String normalizedEmail = email.trim().toLowerCase();
        UserAccount existing = findByEmail(normalizedEmail);
        if (existing != null) {
            if (existing.emailVerified) {
                return new RegistrationResult(false, "El correo electrónico ya está registrado",
                        Map.of("email", "Este correo ya está en uso"), null);
            }
            existing.verificationToken = UUID.randomUUID().toString();
            existing.verificationExpiresAt = LocalDateTime.now().plusHours(24);
            entityManager.merge(existing);
            return new RegistrationResult(false, "Correo de verificación reenviado. Por favor verifica tu correo electrónico.",
                    Map.of(), existing.verificationToken);
        }
        if (findByUsername(username.trim()) != null) {
            return new RegistrationResult(false, "El nombre de usuario ya está en uso",
                    Map.of("username", "Este nombre de usuario ya está en uso"), null);
        }

        UserAccount user = new UserAccount();
        user.username = username.trim();
        user.email = normalizedEmail;
        user.passwordHash = BCrypt.hashpw(password, BCrypt.gensalt(12));
        user.emailVerified = false;
        user.enabled = true;
        user.blocked = false;
        user.failedAttempts = 0;
        user.verificationToken = UUID.randomUUID().toString();
        user.verificationExpiresAt = LocalDateTime.now().plusHours(24);
        user.createdAt = LocalDateTime.now();
        user.updatedAt = LocalDateTime.now();
        user.createdBy = "SYSTEM";
        entityManager.persist(user);
        entityManager.flush();

        boolean firstUser = ((Number) entityManager.createNativeQuery("SELECT COUNT(*) FROM public.\"user\"")
                .getSingleResult()).longValue() == 1;
        assignRole(user.id, firstUser ? "ROLE_ADMIN" : "ROLE_USER");
        linkProvider(user.id, "LOCAL", null);
        return new RegistrationResult(true, "Registro exitoso. Por favor verifica tu correo electrónico.",
                Map.of(), user.verificationToken);
    }

    @Transactional
    public boolean verifyEmail(String token) {
        UserAccount user = findByVerificationToken(token);
        if (user == null || user.verificationExpiresAt == null
                || user.verificationExpiresAt.isBefore(LocalDateTime.now())) {
            return false;
        }
        user.emailVerified = true;
        user.verificationToken = null;
        user.verificationExpiresAt = null;
        entityManager.merge(user);
        return true;
    }

    @Transactional
    public String resendVerification(String email) {
        if (email == null || email.isBlank()) {
            throw new AuthException(400, "Email requerido");
        }
        UserAccount user = findByEmail(email.trim().toLowerCase());
        if (user == null) {
            throw new AuthException(404, "Usuario no encontrado");
        }
        if (user.emailVerified) {
            throw new AuthException(400, "El correo ya está verificado");
        }
        user.verificationToken = UUID.randomUUID().toString();
        user.verificationExpiresAt = LocalDateTime.now().plusHours(24);
        entityManager.merge(user);
        return user.verificationToken;
    }

    @Transactional
    public ResetRequestResult createResetToken(String email, String ipAddress) {
        UserAccount user = findByEmail(email == null ? "" : email.trim().toLowerCase());
        if (user == null) {
            return new ResetRequestResult(null, "No existe una cuenta con ese correo electrónico");
        }
        if (!user.enabled || user.blocked) {
            return new ResetRequestResult(null, user.blocked
                    ? "Tu cuenta está bloqueada. Contacta al administrador para desbloquearla."
                    : "Tu cuenta está deshabilitada. Contacta al administrador para más información.");
        }
        entityManager.createQuery("DELETE FROM PasswordResetToken t WHERE t.userId = :userId")
                .setParameter("userId", user.id)
                .executeUpdate();
        PasswordResetToken token = new PasswordResetToken();
        token.userId = user.id;
        token.token = UUID.randomUUID().toString();
        token.expiresAt = LocalDateTime.now().plusHours(1);
        token.createdAt = LocalDateTime.now();
        token.ipAddress = ipAddress;
        entityManager.persist(token);
        return new ResetRequestResult(token.token, null);
    }

    @Transactional
    public boolean isResetTokenValid(String value) {
        PasswordResetToken token = findResetToken(value);
        return token != null && token.usedAt == null && token.expiresAt.isAfter(LocalDateTime.now());
    }

    @Transactional
    public boolean resetPassword(String tokenValue, String password, String confirmPassword) {
        if (!java.util.Objects.equals(password, confirmPassword)) {
            throw new AuthException(400, "Las contraseñas no coinciden");
        }
        String passwordError = passwordStrengthError(password);
        if (passwordError != null) {
            throw new AuthException(400, passwordError);
        }
        PasswordResetToken token = findResetToken(tokenValue);
        if (token == null || token.usedAt != null || !token.expiresAt.isAfter(LocalDateTime.now())) {
            return false;
        }
        UserAccount user = entityManager.find(UserAccount.class, token.userId);
        if (user == null) {
            return false;
        }
        user.passwordHash = BCrypt.hashpw(password, BCrypt.gensalt(12));
        user.updatedBy = "PASSWORD_RESET";
        user.updatedAt = LocalDateTime.now();
        entityManager.merge(user);
        token.usedAt = LocalDateTime.now();
        entityManager.merge(token);
        return true;
    }

    @Transactional
    public String setPassword(long userId, String password, String confirmPassword) {
        if (!java.util.Objects.equals(password, confirmPassword)) {
            throw new AuthException(400, "Las contraseñas no coinciden");
        }
        String passwordError = passwordStrengthError(password);
        if (passwordError != null) {
            throw new AuthException(400, passwordError);
        }
        UserAccount user = entityManager.find(UserAccount.class, userId);
        if (user == null) {
            throw new AuthException(404, "Usuario no encontrado");
        }
        user.passwordHash = BCrypt.hashpw(password, BCrypt.gensalt(12));
        user.updatedBy = "SET_PASSWORD";
        user.updatedAt = LocalDateTime.now();
        entityManager.merge(user);
        return user.email;
    }

    @Transactional
    public UserAccount googleUser(Map<String, Object> googleClaims) {
        String googleId = requiredClaim(googleClaims, "sub");
        String email = requiredClaim(googleClaims, "email").toLowerCase();
        UserAccount user = findGoogleUser(googleId);
        if (user == null) {
            user = findByEmail(email);
        }
        if (user == null) {
            user = new UserAccount();
            user.username = availableUsername(email);
            user.email = email;
            user.emailVerified = true;
            user.enabled = true;
            user.blocked = false;
            user.failedAttempts = 0;
            user.createdAt = LocalDateTime.now();
            user.updatedAt = LocalDateTime.now();
            user.createdBy = "GOOGLE_OAUTH2";
            user.firstName = stringClaim(googleClaims, "given_name");
            user.lastName = stringClaim(googleClaims, "family_name");
            user.picture = stringClaim(googleClaims, "picture");
            entityManager.persist(user);
            entityManager.flush();
            long totalUsers = ((Number) entityManager.createNativeQuery("SELECT COUNT(*) FROM public.\"user\"")
                    .getSingleResult()).longValue();
            assignRole(user.id, totalUsers == 1 ? "ROLE_ADMIN" : "ROLE_USER");
        } else {
            if (!user.enabled || user.blocked) {
                throw new AuthException(403, user.blocked ? "Cuenta bloqueada" : "Cuenta deshabilitada");
            }
            user.emailVerified = true;
            if (user.firstName == null) {
                user.firstName = stringClaim(googleClaims, "given_name");
            }
            if (user.lastName == null) {
                user.lastName = stringClaim(googleClaims, "family_name");
            }
            if (user.picture == null) {
                user.picture = stringClaim(googleClaims, "picture");
            }
            entityManager.merge(user);
        }
        linkProvider(user.id, "GOOGLE", googleId);
        user.lastAccessAt = LocalDateTime.now();
        entityManager.merge(user);
        touchProvider(user.id, "GOOGLE");
        return user;
    }

    @Transactional
    public String createSession(UserAccount user) {
        return createSession(user, rolesFor(user.id), WEB_TOKEN_TTL);
    }

    @Transactional
    public String createMobileSession(UserAccount user) {
        return createSession(user, rolesFor(user.id), MOBILE_GOOGLE_TOKEN_TTL);
    }

    @Transactional
    public Optional<UserAccount> currentUser(String token) {
        Optional<Map<String, Object>> verified = tokenService.verify(token);
        if (verified.isEmpty()) {
            return currentUserFromWebSession(token);
        }
        Map<String, Object> claims = verified.get();
        if (!"access".equals(claims.get("typ")) || !(claims.get("sub") instanceof String subject)
                || !(claims.get("jti") instanceof String jti)) {
            return Optional.empty();
        }
        long userId;
        try {
            userId = Long.parseLong(subject);
        } catch (NumberFormatException e) {
            return Optional.empty();
        }
        AuthSession session = entityManager.find(AuthSession.class, jti);
        if (session == null || session.revoked || session.expiresAt.isBefore(LocalDateTime.now())) {
            return Optional.empty();
        }
        UserAccount user = entityManager.find(UserAccount.class, userId);
        if (user == null || !user.enabled || user.blocked) {
            return Optional.empty();
        }
        return Optional.of(user);
    }

    @Transactional
    public void revoke(String token) {
        Optional<Map<String, Object>> verified = tokenService.verify(token);
        if (verified.isEmpty()) {
            if (token != null && !token.isBlank()) {
                entityManager.createNativeQuery("DELETE FROM spring_session WHERE session_id = :sessionId")
                        .setParameter("sessionId", token)
                        .executeUpdate();
            }
            return;
        }
        verified.ifPresent(claims -> {
            Object jti = claims.get("jti");
            if (jti instanceof String id) {
                AuthSession session = entityManager.find(AuthSession.class, id);
                if (session != null) {
                    session.revoked = true;
                    entityManager.merge(session);
                }
            }
        });
    }

    private Optional<UserAccount> currentUserFromWebSession(String sessionId) {
        if (sessionId == null || sessionId.isBlank()) {
            return Optional.empty();
        }
        long now = System.currentTimeMillis();
        List<?> principalNames = entityManager.createNativeQuery("""
                        SELECT principal_name
                        FROM spring_session
                        WHERE session_id = :sessionId AND expiry_time > :now
                        """)
                .setParameter("sessionId", sessionId)
                .setParameter("now", now)
                .getResultList();
        if (principalNames.isEmpty() || principalNames.get(0) == null) {
            return Optional.empty();
        }
        entityManager.createNativeQuery("""
                        UPDATE spring_session
                        SET last_access_time = :now,
                            expiry_time = :now + (max_inactive_interval * 1000)
                        WHERE session_id = :sessionId AND expiry_time > :now
                        """)
                .setParameter("now", now)
                .setParameter("sessionId", sessionId)
                .executeUpdate();

        long userId;
        try {
            userId = Long.parseLong(principalNames.get(0).toString().trim());
        } catch (NumberFormatException e) {
            return Optional.empty();
        }
        UserAccount user = entityManager.find(UserAccount.class, userId);
        if (user == null || !user.enabled || user.blocked) {
            return Optional.empty();
        }
        return Optional.of(user);
    }

    private String createWebSession(UserAccount user) {
        long now = System.currentTimeMillis();
        int maxInactiveInterval = (int) WEB_TOKEN_TTL.toSeconds();
        String primaryId = UUID.randomUUID().toString();
        String sessionId = UUID.randomUUID().toString();
        entityManager.createNativeQuery("""
                        INSERT INTO spring_session (
                            primary_id, session_id, creation_time, last_access_time,
                            max_inactive_interval, expiry_time, principal_name
                        ) VALUES (
                            :primaryId, :sessionId, :now, :now,
                            :maxInactiveInterval, :expiryTime, :principalName
                        )
                        """)
                .setParameter("primaryId", primaryId)
                .setParameter("sessionId", sessionId)
                .setParameter("now", now)
                .setParameter("maxInactiveInterval", maxInactiveInterval)
                .setParameter("expiryTime", now + maxInactiveInterval * 1000L)
                .setParameter("principalName", user.id.toString())
                .executeUpdate();
        return sessionId;
    }

    @Transactional
    public UserAccount userById(long id) {
        return entityManager.find(UserAccount.class, id);
    }

    @Transactional
    public UserAccount userByEmail(String email) {
        return findByEmail(email.trim().toLowerCase());
    }

    @Transactional
    public List<String> rolesFor(long userId) {
        return roleNamesFor(userId, false);
    }

    private List<String> roleNamesFor(long userId, boolean displayNames) {
        String roleColumn = displayNames ? "r.nombre_mostrar" : "r.nombre";
        @SuppressWarnings("unchecked")
        List<String> roles = entityManager.createNativeQuery(
                        "SELECT " + roleColumn + " FROM roles r JOIN user_roles ur ON ur.role_id = r.id " +
                                "WHERE ur.user_id = :userId AND COALESCE(r.is_active, TRUE) = TRUE ORDER BY r.priority DESC")
                .setParameter("userId", userId)
                .getResultList();
        return roles;
    }

    @Transactional
    public Map<String, Object> userDto(UserAccount user, boolean includePicture) {
        Map<String, Object> dto = new LinkedHashMap<>();
        dto.put("id", user.id);
        dto.put("nombreUsuario", user.username);
        dto.put("correo", user.email);
        dto.put("nombre", user.firstName);
        dto.put("apellido", user.lastName);
        dto.put("correoVerificado", user.emailVerified);
        dto.put("roles", roleNamesFor(user.id, includePicture));
        if (includePicture) {
            dto.put("picture", user.picture);
        }
        return dto;
    }

    @Transactional
    public String redirectFor(long userId, String appSlug) {
        if (appSlug != null && !appSlug.isBlank()) {
            List<?> applications = entityManager.createNativeQuery(
                            "SELECT id_applications, config_json ->> 'defaultRedirect' FROM applications WHERE slug = :slug AND activo = TRUE")
                    .setParameter("slug", appSlug)
                    .setMaxResults(1)
                    .getResultList();
            if (!applications.isEmpty()) {
                Object[] application = (Object[]) applications.get(0);
                long applicationId = ((Number) application[0]).longValue();
                String redirect = highestPriorityRedirect(userId, applicationId);
                if (redirect != null) {
                    return redirect;
                }
                if (application[1] instanceof String configured && !configured.isBlank()) {
                    return configured;
                }
            }
        }
        String globalRedirect = highestPriorityRedirect(userId, null);
        if (globalRedirect != null) {
            return globalRedirect;
        }
        String fallback = highestPriorityRedirectAny(userId);
        return fallback == null ? "/" : fallback;
    }

    private String createSession(UserAccount user, List<String> roles, Duration ttl) {
        Instant now = Instant.now();
        Instant expiry = now.plus(ttl);
        String jti = UUID.randomUUID().toString();
        entityManager.createQuery("DELETE FROM AuthSession s WHERE s.expiresAt < :now")
                .setParameter("now", LocalDateTime.now())
                .executeUpdate();
        Map<String, Object> claims = new LinkedHashMap<>();
        claims.put("iss", tokenService.issuer());
        claims.put("sub", user.id.toString());
        claims.put("email", user.email);
        claims.put("groups", roles);
        claims.put("typ", "access");
        claims.put("iat", now.getEpochSecond());
        claims.put("exp", expiry.getEpochSecond());
        claims.put("jti", jti);

        AuthSession session = new AuthSession();
        session.id = jti;
        session.userId = user.id;
        session.expiresAt = LocalDateTime.now().plus(ttl);
        session.revoked = false;
        session.createdAt = LocalDateTime.now();
        entityManager.persist(session);
        return tokenService.sign(claims);
    }

    private UserAccount findByEmail(String email) {
        return entityManager.createQuery("FROM UserAccount u WHERE LOWER(u.email) = :email", UserAccount.class)
                .setParameter("email", email)
                .getResultStream()
                .findFirst()
                .orElse(null);
    }

    private UserAccount findByUsername(String username) {
        return entityManager.createQuery("FROM UserAccount u WHERE u.username = :username", UserAccount.class)
                .setParameter("username", username)
                .getResultStream()
                .findFirst()
                .orElse(null);
    }

    private UserAccount findByVerificationToken(String token) {
        return entityManager.createQuery("FROM UserAccount u WHERE u.verificationToken = :token", UserAccount.class)
                .setParameter("token", token)
                .getResultStream()
                .findFirst()
                .orElse(null);
    }

    private PasswordResetToken findResetToken(String token) {
        if (token == null) {
            return null;
        }
        return entityManager.createQuery("FROM PasswordResetToken t WHERE t.token = :token", PasswordResetToken.class)
                .setParameter("token", token)
                .getResultStream()
                .findFirst()
                .orElse(null);
    }

    private UserAccount findGoogleUser(String googleId) {
        List<?> ids = entityManager.createNativeQuery(
                        "SELECT u.id FROM public.\"user\" u JOIN user_proveedores up ON up.user_id = u.id " +
                                "JOIN proveedores p ON p.id = up.proveedor_id " +
                                "WHERE p.nombre = 'GOOGLE' AND up.id_proveedor_externo = :googleId AND up.activo = TRUE")
                .setParameter("googleId", googleId)
                .setMaxResults(1)
                .getResultList();
        return ids.isEmpty() ? null : entityManager.find(UserAccount.class, ((Number) ids.get(0)).longValue());
    }

    private String availableUsername(String email) {
        String base = email.substring(0, email.indexOf('@')).replaceAll("[^A-Za-z0-9_]", "_");
        if (base.length() < 3) {
            base = "user_" + base;
        }
        if (base.length() > 45) {
            base = base.substring(0, 45);
        }
        String candidate = base;
        int suffix = 1;
        while (findByUsername(candidate) != null) {
            candidate = base + "_" + suffix++;
        }
        return candidate;
    }

    private void assignRole(long userId, String roleName) {
        List<?> roleIds = entityManager.createNativeQuery("SELECT id FROM roles WHERE nombre = :name")
                .setParameter("name", roleName)
                .setMaxResults(1)
                .getResultList();
        Object roleId;
        if (roleIds.isEmpty()) {
            LocalDateTime now = LocalDateTime.now();
            roleId = entityManager.createNativeQuery(
                            "INSERT INTO roles (nombre, nombre_mostrar, redirect_after_login, redirect_on_access_denied, is_active, priority, created_at, updated_at, fecha_creacion, fecha_actualizacion) " +
                                    "VALUES (:name, :displayName, '/', '/unauthorized', TRUE, :priority, :now, :now, :now, :now) RETURNING id")
                    .setParameter("name", roleName)
                    .setParameter("displayName", roleName.equals("ROLE_ADMIN") ? "Administrador" : "Usuario")
                    .setParameter("priority", roleName.equals("ROLE_ADMIN") ? 100 : 0)
                    .setParameter("now", now)
                    .getSingleResult();
        } else {
            roleId = roleIds.get(0);
        }
        entityManager.createNativeQuery(
                        "INSERT INTO user_roles (user_id, role_id) VALUES (:userId, :roleId) ON CONFLICT DO NOTHING")
                .setParameter("userId", userId)
                .setParameter("roleId", roleId)
                .executeUpdate();
    }

    private void linkProvider(long userId, String providerName, String externalId) {
        List<?> providerIds = entityManager.createNativeQuery("SELECT id FROM proveedores WHERE nombre = :name AND habilitado = TRUE")
                .setParameter("name", providerName)
                .setMaxResults(1)
                .getResultList();
        if (providerIds.isEmpty()) {
            throw new IllegalStateException("Proveedor " + providerName + " no encontrado o deshabilitado en la base de datos");
        }
        entityManager.createNativeQuery(
                        "INSERT INTO user_proveedores (user_id, proveedor_id, id_proveedor_externo, fecha_vinculacion, ultimo_uso, activo) " +
                                "VALUES (:userId, :providerId, :externalId, :now, :now, TRUE) " +
                                "ON CONFLICT (user_id, proveedor_id) DO UPDATE SET id_proveedor_externo = EXCLUDED.id_proveedor_externo, ultimo_uso = EXCLUDED.ultimo_uso, activo = TRUE")
                .setParameter("userId", userId)
                .setParameter("providerId", providerIds.get(0))
                .setParameter("externalId", externalId)
                .setParameter("now", LocalDateTime.now())
                .executeUpdate();
    }

    private void touchProvider(long userId, String providerName) {
        entityManager.createNativeQuery(
                        "UPDATE user_proveedores SET ultimo_uso = :now " +
                                "WHERE user_id = :userId AND proveedor_id = " +
                                "(SELECT id FROM proveedores WHERE nombre = :providerName)")
                .setParameter("now", LocalDateTime.now())
                .setParameter("userId", userId)
                .setParameter("providerName", providerName)
                .executeUpdate();
    }

    private String highestPriorityRedirect(long userId, Long applicationId) {
        String applicationCondition = applicationId == null
                ? "r.applications_id IS NULL"
                : "r.applications_id = :applicationId";
        jakarta.persistence.Query query = entityManager.createNativeQuery(
                "SELECT r.redirect_after_login FROM roles r JOIN user_roles ur ON ur.role_id = r.id " +
                        "WHERE ur.user_id = :userId AND COALESCE(r.is_active, TRUE) = TRUE AND " +
                        applicationCondition + " ORDER BY r.priority DESC");
        query.setParameter("userId", userId);
        if (applicationId != null) {
            query.setParameter("applicationId", applicationId);
        }
        query.setMaxResults(1);
        List<?> redirects = query.getResultList();
        return redirects.isEmpty() ? null : (String) redirects.get(0);
    }

    private String highestPriorityRedirectAny(long userId) {
        List<?> redirects = entityManager.createNativeQuery(
                        "SELECT r.redirect_after_login FROM roles r JOIN user_roles ur ON ur.role_id = r.id " +
                                "WHERE ur.user_id = :userId AND COALESCE(r.is_active, TRUE) = TRUE ORDER BY r.priority DESC")
                .setParameter("userId", userId)
                .setMaxResults(1)
                .getResultList();
        return redirects.isEmpty() ? null : (String) redirects.get(0);
    }

    private Map<String, String> validateRegistration(String username, String email, String password, boolean termsAccepted) {
        Map<String, String> errors = new LinkedHashMap<>();
        if (username == null || username.isBlank()) {
            errors.put("username", "El nombre de usuario es requerido");
        } else if (username.length() < 3) {
            errors.put("username", "El nombre de usuario debe tener al menos 3 caracteres");
        } else if (username.length() > 50) {
            errors.put("username", "El nombre de usuario no puede tener más de 50 caracteres");
        } else if (!username.matches("^[a-zA-Z0-9_]+$")) {
            errors.put("username", "El nombre de usuario solo puede contener letras, números y guiones bajos");
        }
        if (email == null || email.isBlank()) {
            errors.put("email", "El correo electrónico es requerido");
        } else if (!email.matches("^[A-Za-z0-9+_.-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$")) {
            errors.put("email", "El correo electrónico no es válido");
        }
        if (password == null || password.isBlank()) {
            errors.put("password", "La contraseña es requerida");
        } else if (password.length() < 6) {
            errors.put("password", "La contraseña debe tener al menos 6 caracteres");
        } else if (password.length() > 100) {
            errors.put("password", "La contraseña no puede tener más de 100 caracteres");
        }
        if (!termsAccepted) {
            errors.put("terms", "Debes aceptar los términos y condiciones");
        }
        return errors;
    }

    private String passwordStrengthError(String password) {
        if (password == null || password.length() < 8) {
            return "La contraseña debe tener al menos 8 caracteres";
        }
        if (password.length() > 100) {
            return "La contraseña no puede tener más de 100 caracteres";
        }
        if (password.chars().noneMatch(Character::isUpperCase)) {
            return "La contraseña debe contener al menos una letra mayúscula";
        }
        if (password.chars().noneMatch(Character::isLowerCase)) {
            return "La contraseña debe contener al menos una letra minúscula";
        }
        if (password.chars().noneMatch(Character::isDigit)) {
            return "La contraseña debe contener al menos un número";
        }
        if (password.chars().noneMatch(c -> !Character.isLetterOrDigit(c))) {
            return "La contraseña debe contener al menos un carácter especial (@, #, $, %, &, etc.)";
        }
        return null;
    }

    private boolean matchesPassword(String password, String hash) {
        try {
            return BCrypt.checkpw(password, hash);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private String requiredClaim(Map<String, Object> claims, String name) {
        String value = stringClaim(claims, name);
        if (value == null || value.isBlank()) {
            throw new AuthException(400, "No se pudo obtener " + name + " de Google");
        }
        return value;
    }

    private String stringClaim(Map<String, Object> claims, String name) {
        Object value = claims.get(name);
        return value instanceof String text ? text : null;
    }

    public static final class AuthException extends RuntimeException {
        private final int status;
        private final UserAccount user;

        public AuthException(int status, String message) {
            this(status, message, null);
        }

        public AuthException(int status, String message, UserAccount user) {
            super(message);
            this.status = status;
            this.user = user;
        }

        public int status() {
            return status;
        }

        public UserAccount user() {
            return user;
        }
    }
}
