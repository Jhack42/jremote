package org.benchmark.auth;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;

@ApplicationScoped
public class GoogleIdentityClient {
    private static final String TOKEN_INFO_URL = "https://oauth2.googleapis.com/tokeninfo?id_token=";
    private static final String TOKEN_URL = "https://oauth2.googleapis.com/token";

    @Inject
    ObjectMapper objectMapper;

    @ConfigProperty(name = "auth.google.client-id")
    String clientId;

    @ConfigProperty(name = "auth.google.client-secret")
    String clientSecret;

    @ConfigProperty(name = "auth.google.redirect-uri")
    String redirectUri;

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .build();

    public Map<String, Object> verifyIdToken(String idToken) {
        if (idToken == null || idToken.isBlank()) {
            throw new AuthService.AuthException(400, "ID Token requerido");
        }
        requireClientId();
        try {
            String url = TOKEN_INFO_URL + URLEncoder.encode(idToken, StandardCharsets.UTF_8);
            HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                    .timeout(Duration.ofSeconds(10))
                    .GET()
                    .build();
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw new AuthService.AuthException(401, "Token inválido o expirado");
            }
            Map<String, Object> claims = objectMapper.readValue(response.body(), new TypeReference<Map<String, Object>>() {});
            validateGoogleClaims(claims);
            return claims;
        } catch (AuthService.AuthException e) {
            throw e;
        } catch (Exception e) {
            throw new AuthService.AuthException(502, "No se pudo validar el token con Google");
        }
    }

    public Map<String, Object> exchangeCode(String code) {
        return exchangeCode(code, redirectUri);
    }

    public Map<String, Object> exchangeCode(String code, String callbackUri) {
        requireClientId();
        if (clientSecret == null || clientSecret.isBlank() || "not-configured".equals(clientSecret)) {
            throw new AuthService.AuthException(503, "Google OAuth authentication is not configured");
        }
        if (callbackUri == null || callbackUri.isBlank()) {
            throw new AuthService.AuthException(503, "Google OAuth redirect URI is not configured");
        }
        try {
            String form = "code=" + encode(code)
                    + "&client_id=" + encode(clientId)
                    + "&client_secret=" + encode(clientSecret)
                    + "&redirect_uri=" + encode(callbackUri)
                    + "&grant_type=authorization_code";
            HttpRequest request = HttpRequest.newBuilder(URI.create(TOKEN_URL))
                    .timeout(Duration.ofSeconds(10))
                    .header("Content-Type", "application/x-www-form-urlencoded")
                    .POST(HttpRequest.BodyPublishers.ofString(form))
                    .build();
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw new AuthService.AuthException(401, "Google rechazó el código de autorización");
            }
            Map<String, Object> tokenResponse = objectMapper.readValue(response.body(), new TypeReference<Map<String, Object>>() {});
            Object idToken = tokenResponse.get("id_token");
            if (!(idToken instanceof String value)) {
                throw new AuthService.AuthException(401, "Google no devolvió un ID Token");
            }
            return verifyIdToken(value);
        } catch (AuthService.AuthException e) {
            throw e;
        } catch (Exception e) {
            throw new AuthService.AuthException(502, "No se pudo completar el inicio de sesión con Google");
        }
    }

    private void validateGoogleClaims(Map<String, Object> claims) {
        if (!clientId.equals(claims.get("aud"))) {
            throw new AuthService.AuthException(401, "Token no válido para esta aplicación");
        }
        Object expiry = claims.get("exp");
        long expirySeconds;
        try {
            expirySeconds = Long.parseLong(String.valueOf(expiry));
        } catch (NumberFormatException e) {
            throw new AuthService.AuthException(401, "Token de Google inválido");
        }
        if (expirySeconds <= Instant.now().getEpochSecond()) {
            throw new AuthService.AuthException(401, "Token expirado");
        }
        if (!"true".equalsIgnoreCase(String.valueOf(claims.get("email_verified")))) {
            throw new AuthService.AuthException(403, "Google no verificó el correo electrónico");
        }
        Object issuer = claims.get("iss");
        if (issuer != null && !("accounts.google.com".equals(issuer) || "https://accounts.google.com".equals(issuer))) {
            throw new AuthService.AuthException(401, "Emisor de token inválido");
        }
    }

    private void requireClientId() {
        if (clientId == null || clientId.isBlank() || "not-configured".equals(clientId)) {
            throw new AuthService.AuthException(503, "Google authentication is not configured");
        }
    }

    private String encode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }
}
