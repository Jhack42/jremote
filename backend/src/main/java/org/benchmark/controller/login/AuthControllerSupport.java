package org.benchmark.controller.login;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.jboss.logging.Logger;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.EmailService;
import org.benchmark.auth.UserAccount;

import java.net.URLEncoder;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

@ApplicationScoped
public class AuthControllerSupport {
    private static final Logger LOG = Logger.getLogger(AuthControllerSupport.class);
    public static final long TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60L;

    @Inject
    AuthService auth;

    @Inject
    EmailService emailService;

    @ConfigProperty(name = "auth.frontend-origin")
    String frontendOrigins;

    @ConfigProperty(name = "auth.jwt.cookie-secure")
    boolean secureCookie;

    @ConfigProperty(name = "auth.dev-expose-tokens")
    boolean exposeDevelopmentTokens;

    public Response check(HttpHeaders headers, boolean includePicture) {
        Optional<UserAccount> user = auth.currentUser(tokenFrom(headers));
        if (user.isEmpty()) {
            return Response.ok(Map.of("authenticated", false)).build();
        }
        return Response.ok(Map.of("authenticated", true, "user", auth.userDto(user.get(), includePicture))).build();
    }

    public Response resendVerification(Map<String, String> request) {
        String email = request == null ? null : request.get("email");
        try {
            String token = auth.resendVerification(email);
            UserAccount user = auth.userByEmail(email);
            boolean sent = sendVerification(user.email, user.username, token);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("success", sent);
            body.put("message", sent ? "Email de verificación enviado" : "No se pudo enviar el email de verificación");
            if (!sent && exposeDevelopmentTokens) {
                body.put("devToken", token);
            }
            return Response.status(sent || exposeDevelopmentTokens ? 200 : 500).entity(body).build();
        } catch (AuthService.AuthException e) {
            return error(e.status(), e.getMessage());
        }
    }

    public boolean sendVerification(String email, String username, String token) {
        try {
            emailService.sendVerification(email, username, token);
            return true;
        } catch (Exception e) {
            LOG.error("Unable to send verification email", e);
            return false;
        }
    }

    public Response error(int status, String message) {
        return Response.status(status).entity(Map.of("success", false, "message", message)).build();
    }

    public Response loginError(AuthService.AuthException exception, boolean includePicture) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", false);
        body.put("message", exception.getMessage());
        UserAccount user = exception.user();
        if (user != null) {
            Map<String, Object> dto = new LinkedHashMap<>();
            dto.put("id", user.id);
            dto.put("nombreUsuario", user.username);
            dto.put("correo", user.email);
            dto.put("nombre", user.firstName);
            dto.put("apellido", user.lastName);
            dto.put("correoVerificado", user.emailVerified);
            dto.put("roles", List.of());
            if (includePicture) {
                dto.put("picture", user.picture);
            }
            body.put("user", dto);
        }
        return Response.status(exception.status()).entity(body).build();
    }

    public String tokenFrom(HttpHeaders headers) {
        return tokenFrom(headers.getHeaderString(HttpHeaders.AUTHORIZATION),
                headers.getHeaderString(HttpHeaders.COOKIE));
    }

    public String tokenFrom(String authorization, String cookieHeader) {
        String bearer = bearerToken(authorization);
        if (bearer != null) {
            return bearer;
        }
        String sessionToken = cookieValue(cookieHeader, "LUNA_SESSION");
        if (sessionToken != null) {
            return sessionToken;
        }
        return cookieValue(cookieHeader, "auth_token");
    }

    public String bearerToken(HttpHeaders headers) {
        return bearerToken(headers.getHeaderString(HttpHeaders.AUTHORIZATION));
    }

    private String bearerToken(String authorization) {
        if (authorization == null || !authorization.regionMatches(true, 0, "Bearer ", 0, 7)) {
            return null;
        }
        return authorization.substring(7).trim();
    }

    private String cookieValue(String cookieHeader, String name) {
        if (cookieHeader == null) {
            return null;
        }
        for (String cookie : cookieHeader.split(";")) {
            String[] pair = cookie.trim().split("=", 2);
            if (pair.length == 2 && name.equals(pair[0])) {
                return pair[1];
            }
        }
        return null;
    }

    public String authCookie(String token, long maxAge) {
        return "LUNA_SESSION=" + token + "; Path=/; Max-Age=" + maxAge
                + "; HttpOnly; SameSite=" + (secureCookie ? "None; Secure" : "Lax");
    }

    public String clearLegacyAuthCookie() {
        return "auth_token=; Path=/; Max-Age=0; HttpOnly; SameSite="
                + (secureCookie ? "None; Secure" : "Lax");
    }

    public String stateCookie(String state, long maxAge) {
        return "oauth_state=" + state + "; Path=/api/auth/google; Max-Age=" + maxAge
                + "; HttpOnly; SameSite=Lax" + (secureCookie ? "; Secure" : "");
    }

    public boolean exposeDevelopmentTokens() {
        return exposeDevelopmentTokens;
    }

    public String frontendOrigin() {
        return frontendOrigins.split(",")[0].trim().replaceAll("/+$", "");
    }

    public String frontendOrigin(HttpHeaders headers) {
        return selectFrontendOrigin(headers.getHeaderString("Origin"),
                headers.getHeaderString("Referer"), frontendOrigins);
    }

    static String selectFrontendOrigin(String requestOrigin, String referer, String allowedOrigins) {
        for (String candidate : new String[]{requestOrigin, referer}) {
            String origin = extractOrigin(candidate);
            if (origin != null && isAllowedOrigin(origin, allowedOrigins)) {
                return origin;
            }
        }
        return allowedOrigins.split(",")[0].trim().replaceAll("/+$", "");
    }

    private static String extractOrigin(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        try {
            URI uri = URI.create(value.trim());
            String scheme = uri.getScheme();
            if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                    || uri.getHost() == null || uri.getRawUserInfo() != null) {
                return null;
            }
            int port = uri.getPort();
            boolean defaultPort = port == -1
                    || ("http".equalsIgnoreCase(scheme) && port == 80)
                    || ("https".equalsIgnoreCase(scheme) && port == 443);
            return uri.getScheme().toLowerCase(java.util.Locale.ROOT) + "://"
                    + uri.getHost().toLowerCase(java.util.Locale.ROOT)
                    + (defaultPort ? "" : ":" + port);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static boolean isAllowedOrigin(String origin, String allowedOrigins) {
        for (String allowed : allowedOrigins.split(",")) {
            String allowedOrigin = extractOrigin(allowed);
            if (origin.equals(allowedOrigin)) {
                return true;
            }
        }
        return false;
    }

    public String clientIp(HttpHeaders headers) {
        String forwarded = headers.getHeaderString("X-Forwarded-For");
        return forwarded == null || forwarded.isBlank() ? "unknown" : forwarded.split(",")[0].trim();
    }

    public String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
}
