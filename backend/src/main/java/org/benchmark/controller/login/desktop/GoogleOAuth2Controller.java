package org.benchmark.controller.login.desktop;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.jboss.logging.Logger;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.AuthTokenService;
import org.benchmark.auth.GoogleIdentityClient;
import org.benchmark.auth.UserAccount;
import org.benchmark.controller.login.AuthControllerSupport;

import java.net.URI;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.UUID;

@ApplicationScoped
@Path("/api/desktop/auth/google")
public class GoogleOAuth2Controller {
    private static final long STATE_TTL_SECONDS = 600;
    private static final long EXCHANGE_TTL_SECONDS = 90;
    private static final Logger LOG = Logger.getLogger(GoogleOAuth2Controller.class);
    private final ConcurrentMap<String, Instant> pendingDesktopStates = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, PendingDesktopGrant> pendingDesktopGrants = new ConcurrentHashMap<>();

    private record PendingDesktopGrant(String accessToken, Map<String, Object> user, Instant expiresAt) {}

    @Inject
    AuthService auth;

    @Inject
    AuthTokenService tokenService;

    @Inject
    GoogleIdentityClient googleClient;

    @Inject
    AuthControllerSupport support;

    @ConfigProperty(name = "auth.cors.origins")
    String allowedOrigins;

    @ConfigProperty(name = "auth.google.client-id")
    String googleClientId;

    @ConfigProperty(name = "auth.google.redirect-uri")
    String googleRedirectUri;

    @ConfigProperty(name = "auth.google.desktop-redirect-uri")
    String desktopGoogleRedirectUri;

    @POST
    @Path("/prepare")
    public Response prepareOAuth2Login(Map<String, Object> deviceData) {
        return Response.ok(Map.of("success", true, "message", "Información del dispositivo recibida")).build();
    }

    @GET
    @Path("/redirect")
    public Response getGoogleAuthUrl(@QueryParam("frontend_url") String frontendUrl) {
        if (!isAllowedFrontend(frontendUrl)) {
            return support.error(400, "Frontend URL no permitida");
        }
        if (googleClientId == null || googleClientId.isBlank() || "not-configured".equals(googleClientId)) {
            return support.error(503, "Google OAuth no está configurado");
        }
        if (desktopGoogleRedirectUri == null || desktopGoogleRedirectUri.isBlank()) {
            return support.error(503, "La URI de retorno OAuth de Desktop no está configurada");
        }
        removeExpiredEntries();
        Map<String, Object> stateClaims = new LinkedHashMap<>();
        stateClaims.put("iss", tokenService.issuer());
        stateClaims.put("typ", "oauth-state");
        stateClaims.put("exp", Instant.now().plusSeconds(STATE_TTL_SECONDS).getEpochSecond());
        stateClaims.put("frontend", normalizeFrontend(frontendUrl));
        stateClaims.put("app", "jremote-desktop");
        stateClaims.put("nonce", UUID.randomUUID().toString());
        String state = tokenService.sign(stateClaims);
        pendingDesktopStates.put(state, Instant.now().plusSeconds(STATE_TTL_SECONDS));
        String authUrl = "https://accounts.google.com/o/oauth2/v2/auth"
                + "?client_id=" + support.encode(googleClientId)
                + "&redirect_uri=" + support.encode(desktopGoogleRedirectUri)
                + "&response_type=code&scope=" + support.encode("email profile")
                + "&state=" + support.encode(state)
                + "&access_type=offline&prompt=consent";
        return Response.ok(Map.of("success", true, "redirect_url", authUrl,
                "message", "Redirigiendo a Google OAuth2")).build();
    }

    @GET
    @Path("/callback")
    @Produces(MediaType.TEXT_HTML)
    public Response handleGoogleCallback(@QueryParam("code") String code,
                                         @QueryParam("state") String state,
                                         @QueryParam("error") String providerError) {
        var claims = tokenService.verify(state);
        if (state == null || claims.isEmpty()
                || !"oauth-state".equals(claims.get().get("typ"))
                || !"jremote-desktop".equals(claims.get().get("app"))
                || !(claims.get().get("frontend") instanceof String frontend)
                || !isAllowedFrontend(frontend)
                || pendingDesktopStates.remove(state) == null) {
            return Response.status(400).entity("Invalid OAuth state").type(MediaType.TEXT_PLAIN)
                    .build();
        }
        if (providerError != null) {
            return redirectWithError(frontend, providerError);
        }
        if (code == null || code.isBlank()) {
            return Response.status(400).entity("Authorization code is required").type(MediaType.TEXT_PLAIN)
                    .build();
        }
        try {
            Map<String, Object> googleClaims = googleClient.exchangeCode(code, desktopGoogleRedirectUri);
            UserAccount user = auth.googleUser(googleClaims);
            String token = auth.createSession(user);
            String exchangeCode = UUID.randomUUID().toString();
            pendingDesktopGrants.put(exchangeCode, new PendingDesktopGrant(
                    token,
                    auth.userDto(user, true),
                    Instant.now().plusSeconds(EXCHANGE_TTL_SECONDS)));
            return Response.seeOther(URI.create(landingPage(frontend)
                    + "?oauth_code=" + support.encode(exchangeCode))).build();
        } catch (AuthService.AuthException e) {
            return redirectWithError(frontend, e.getMessage());
        } catch (Exception e) {
            LOG.error("Google web authentication failed", e);
            return redirectWithError(frontend, "Error al autenticar con Google");
        }
    }

    @POST
    @Path("/exchange")
    public Response exchangeDesktopGrant(Map<String, String> request, @Context HttpHeaders headers) {
        if (!isAllowedFrontend(headers.getHeaderString("Origin"))) {
            return support.error(403, "Origen de Desktop no permitido");
        }
        String code = request == null ? null : request.get("code");
        if (code == null || code.isBlank()) {
            return support.error(400, "Código de autenticación requerido");
        }
        removeExpiredEntries();
        PendingDesktopGrant grant = pendingDesktopGrants.remove(code);
        if (grant == null || grant.expiresAt().isBefore(Instant.now())) {
            return support.error(400, "El código de autenticación es inválido o expiró");
        }
        return Response.ok(Map.of(
                        "success", true,
                        "accessToken", grant.accessToken(),
                        "user", grant.user()))
                .header("Set-Cookie", support.authCookie(
                        grant.accessToken(), AuthControllerSupport.TOKEN_TTL_SECONDS))
                .build();
    }

    private Response redirectWithError(String frontend, String message) {
        return Response.seeOther(URI.create(
                landingPage(frontend) + "?oauth_error=" + support.encode(message))).build();
    }

    private boolean isAllowedFrontend(String frontend) {
        if (frontend == null || frontend.isBlank()) {
            return false;
        }
        try {
            URI uri = URI.create(frontend);
            if (uri.getHost() == null || uri.getUserInfo() != null
                    || (uri.getRawPath() != null && !uri.getRawPath().isEmpty() && !"/".equals(uri.getRawPath()))
                    || uri.getRawQuery() != null || uri.getRawFragment() != null) {
                return false;
            }
            if ("jremote".equalsIgnoreCase(uri.getScheme())) {
                return "app".equalsIgnoreCase(uri.getHost()) && uri.getPort() == -1;
            }
            if (!("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))) {
                return false;
            }
            String origin = normalizeFrontend(frontend);
            return java.util.Arrays.stream(allowedOrigins.split(","))
                    .map(String::trim)
                    .filter(value -> !value.isEmpty())
                    .anyMatch(value -> origin.equalsIgnoreCase(normalizeFrontend(value)));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private String normalizeFrontend(String frontend) {
        URI uri = URI.create(frontend);
        return uri.getScheme().toLowerCase(java.util.Locale.ROOT) + "://"
                + uri.getAuthority().toLowerCase(java.util.Locale.ROOT);
    }

    private String landingPage(String frontend) {
        return "jremote".equalsIgnoreCase(URI.create(frontend).getScheme())
                ? frontend + "/index.html"
                : frontend + "/";
    }

    private void removeExpiredEntries() {
        Instant now = Instant.now();
        pendingDesktopStates.entrySet().removeIf(entry -> entry.getValue().isBefore(now));
        pendingDesktopGrants.entrySet().removeIf(entry -> entry.getValue().expiresAt().isBefore(now));
    }
}
