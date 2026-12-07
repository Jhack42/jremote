package org.benchmark.controller.login.nextjs;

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
import java.util.Optional;
import java.util.UUID;

@Path("/api/auth/google")
public class GoogleOAuth2Controller {
    private static final Logger LOG = Logger.getLogger(GoogleOAuth2Controller.class);

    @Inject
    AuthService auth;

    @Inject
    AuthTokenService tokenService;

    @Inject
    GoogleIdentityClient googleClient;

    @Inject
    AuthControllerSupport support;

    @ConfigProperty(name = "auth.frontend-origin")
    String frontendOrigins;

    @ConfigProperty(name = "auth.google.client-id")
    String googleClientId;

    @ConfigProperty(name = "auth.google.redirect-uri")
    String googleRedirectUri;

    @POST
    @Path("/prepare")
    public Response prepareOAuth2Login(Map<String, Object> deviceData) {
        return Response.ok(Map.of("success", true, "message", "Información del dispositivo recibida")).build();
    }

    @GET
    @Path("/redirect")
    public Response getGoogleAuthUrl(@QueryParam("frontend_url") String frontendUrl,
                                     @QueryParam("app_source") String appSource) {
        if (!isAllowedFrontend(frontendUrl)) {
            return support.error(400, "Frontend URL no permitida");
        }
        if (googleClientId == null || googleClientId.isBlank() || "not-configured".equals(googleClientId)) {
            return support.error(503, "Google OAuth no está configurado");
        }
        Map<String, Object> stateClaims = new LinkedHashMap<>();
        stateClaims.put("iss", tokenService.issuer());
        stateClaims.put("typ", "oauth-state");
        stateClaims.put("exp", Instant.now().plusSeconds(600).getEpochSecond());
        stateClaims.put("frontend", normalizeFrontend(frontendUrl));
        stateClaims.put("app", appSource == null || appSource.isBlank() ? "luna_market" : appSource);
        stateClaims.put("nonce", UUID.randomUUID().toString());
        String state = tokenService.sign(stateClaims);
        String authUrl = "https://accounts.google.com/o/oauth2/v2/auth"
                + "?client_id=" + support.encode(googleClientId)
                + "&redirect_uri=" + support.encode(googleRedirectUri)
                + "&response_type=code&scope=" + support.encode("email profile")
                + "&state=" + support.encode(state)
                + "&access_type=offline&prompt=consent";
        return Response.ok(Map.of("success", true, "redirect_url", authUrl,
                        "message", "Redirigiendo a Google OAuth2"))
                .header("Set-Cookie", support.stateCookie(state, 600))
                .build();
    }

    @GET
    @Path("/callback")
    @Produces(MediaType.TEXT_HTML)
    public Response handleGoogleCallback(@QueryParam("code") String code,
                                         @QueryParam("state") String state,
                                         @QueryParam("error") String providerError,
                                         @Context HttpHeaders headers) {
        jakarta.ws.rs.core.Cookie stateCookie = headers.getCookies().get("oauth_state");
        String cookieValue = stateCookie == null ? null : stateCookie.getValue();
        Optional<Map<String, Object>> claims = tokenService.verify(state);
        if (state == null || !state.equals(cookieValue) || claims.isEmpty()
                || !"oauth-state".equals(claims.get().get("typ"))
                || !(claims.get().get("frontend") instanceof String frontend)
                || !isAllowedFrontend(frontend)) {
            return Response.status(400).entity("Invalid OAuth state").type(MediaType.TEXT_PLAIN)
                    .header("Set-Cookie", support.stateCookie("", 0)).build();
        }
        if (providerError != null) {
            return redirectWithError(frontend, providerError);
        }
        if (code == null || code.isBlank()) {
            return Response.status(400).entity("Authorization code is required").type(MediaType.TEXT_PLAIN)
                    .header("Set-Cookie", support.stateCookie("", 0)).build();
        }
        try {
            Map<String, Object> googleClaims = googleClient.exchangeCode(code);
            UserAccount user = auth.googleUser(googleClaims);
            String token = auth.createSession(user);
            return Response.seeOther(URI.create(frontend + "/login?oauth=success"))
                    .header("Set-Cookie", support.authCookie(token, AuthControllerSupport.TOKEN_TTL_SECONDS))
                    .header("Set-Cookie", support.stateCookie("", 0))
                    .build();
        } catch (AuthService.AuthException e) {
            return redirectWithError(frontend, e.getMessage());
        } catch (Exception e) {
            LOG.error("Google web authentication failed", e);
            return redirectWithError(frontend, "Error al autenticar con Google");
        }
    }

    private Response redirectWithError(String frontend, String message) {
        return Response.seeOther(URI.create(frontend + "/login?error=" + support.encode(message)))
                .header("Set-Cookie", support.stateCookie("", 0))
                .build();
    }

    private boolean isAllowedFrontend(String frontend) {
        if (frontend == null || frontend.isBlank()) {
            return false;
        }
        try {
            URI uri = URI.create(frontend);
            if (!("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))
                    || uri.getHost() == null || uri.getUserInfo() != null) {
                return false;
            }
            String origin = uri.getScheme() + "://" + uri.getAuthority();
            return java.util.Arrays.stream(frontendOrigins.split(","))
                    .map(String::trim)
                    .filter(value -> !value.isEmpty())
                    .anyMatch(value -> origin.equals(normalizeFrontend(value)));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private String normalizeFrontend(String frontend) {
        URI uri = URI.create(frontend);
        return uri.getScheme() + "://" + uri.getAuthority();
    }
}
