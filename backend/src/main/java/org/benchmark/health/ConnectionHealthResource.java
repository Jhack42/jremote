package org.benchmark.health;

import io.smallrye.common.annotation.Blocking;
import jakarta.inject.Inject;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.MediaType;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.jboss.logging.Logger;

import javax.sql.DataSource;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@Path("/api/health")
@Produces(MediaType.APPLICATION_JSON)
public class ConnectionHealthResource {
    private static final Logger LOG = Logger.getLogger(ConnectionHealthResource.class);
    private static final Duration CHECK_TIMEOUT = Duration.ofSeconds(2);

    @Inject
    DataSource dataSource;

    @ConfigProperty(name = "quarkus.mailer.host")
    String mailHost;

    @ConfigProperty(name = "quarkus.mailer.port")
    int mailPort;

    @ConfigProperty(name = "auth.google.client-id")
    String googleClientId;

    @ConfigProperty(name = "auth.google.client-secret")
    String googleClientSecret;

    @ConfigProperty(name = "minio.endpoint")
    String minioEndpoint;

    @ConfigProperty(name = "python-microservice.base-url")
    String pythonBaseUrl;

    @ConfigProperty(name = "python-microservice.internal-url")
    String pythonInternalUrl;

    @ConfigProperty(name = "video-processing.windows-server.base-url")
    String videoProcessingUrl;

    @ConfigProperty(name = "video-processing.backend-server.base-url")
    String backendUrl;

    private final HttpClient httpClient = HttpClient.newBuilder()
            .connectTimeout(CHECK_TIMEOUT)
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    @GET
    @Path("/connections")
    @Blocking
    public Map<String, Object> connections() {
        List<Map<String, Object>> checks = new ArrayList<>();
        Map<String, Object> statistics = new LinkedHashMap<>();

        checks.add(databaseCheck(statistics));
        checks.add(tcpCheck("SMTP", mailHost, mailPort, "Conexión al servidor de correo"));
        checks.add(configuredCheck("Google OAuth",
                configured(googleClientId) && configured(googleClientSecret),
                "Credenciales configuradas; la autenticación no se prueba desde este panel"));
        checks.add(httpCheck("MinIO", appendPath(minioEndpoint, "/minio/health/live")));
        checks.add(httpCheck("Microservicio Python", pythonBaseUrl));
        checks.add(httpCheck("Microservicio Python interno", pythonInternalUrl));
        checks.add(httpCheck("Procesamiento de video", videoProcessingUrl));
        checks.add(httpCheck("Backend de video", backendUrl));

        long connected = checks.stream().filter(check -> "connected".equals(check.get("status"))).count();
        long errors = checks.stream().filter(check -> "error".equals(check.get("status"))).count();
        long unconfigured = checks.stream().filter(check -> "unconfigured".equals(check.get("status"))).count();
        String overall = errors > 0 ? connected > 0 ? "partial" : "error"
                : unconfigured > 0 ? "partial" : "connected";

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("status", overall);
        response.put("checkedAt", java.time.Instant.now().toString());
        response.put("connectedCount", connected);
        response.put("errorCount", errors);
        response.put("checks", checks);
        response.put("statistics", statistics);
        return response;
    }

    private Map<String, Object> databaseCheck(Map<String, Object> statistics) {
        long startedAt = System.nanoTime();
        try (Connection connection = dataSource.getConnection()) {
            var metadata = connection.getMetaData();
            try {
                statistics.put("users", countRows(connection, "SELECT COUNT(*) FROM public.\"user\""));
                statistics.put("roles", countRows(connection, "SELECT COUNT(*) FROM public.roles"));
                statistics.put("authSessions", countRows(connection, "SELECT COUNT(*) FROM public.auth_sessions"));
            } catch (Exception e) {
                LOG.warn("Database statistics query failed", e);
                statistics.put("error", "No se pudieron leer las estadísticas; verifica que el esquema de autenticación esté instalado");
            }
            return check("PostgreSQL", "connected",
                    metadata.getDatabaseProductName() + " " + metadata.getDatabaseProductVersion(),
                    elapsedMillis(startedAt));
        } catch (Exception e) {
            LOG.warn("Database health check failed", e);
            return check("PostgreSQL", "error", databaseErrorMessage(e), elapsedMillis(startedAt));
        }
    }

    private String databaseErrorMessage(Exception exception) {
        Throwable cause = exception;
        while (cause.getCause() != null && cause.getCause() != cause) {
            cause = cause.getCause();
        }

        String message = cause.getMessage();
        if (message != null && message.toLowerCase(java.util.Locale.ROOT).contains("no password was provided")) {
            return "PostgreSQL requiere contraseña; configura DATABASE_PASSWORD para Quarkus";
        }
        if (message != null && message.toLowerCase(java.util.Locale.ROOT).contains("password authentication failed")) {
            return "PostgreSQL rechazó la contraseña configurada en DATABASE_PASSWORD";
        }
        if (cause instanceof SQLException sqlException && sqlException.getSQLState() != null) {
            return "No se pudo conectar a PostgreSQL (SQLState " + sqlException.getSQLState() + ")";
        }
        return "No se pudo conectar a PostgreSQL (" + cause.getClass().getSimpleName() + ")";
    }

    private long countRows(Connection connection, String sql) throws Exception {
        try (Statement statement = connection.createStatement();
             ResultSet resultSet = statement.executeQuery(sql)) {
            resultSet.next();
            return resultSet.getLong(1);
        }
    }

    private Map<String, Object> tcpCheck(String name, String host, int port, String description) {
        long startedAt = System.nanoTime();
        if (host == null || host.isBlank()) {
            return check(name, "unconfigured", "Host no configurado", elapsedMillis(startedAt));
        }
        try (java.net.Socket socket = new java.net.Socket()) {
            socket.connect(new InetSocketAddress(host, port), (int) CHECK_TIMEOUT.toMillis());
            return check(name, "connected", description + " — disponible",
                    elapsedMillis(startedAt));
        } catch (Exception e) {
            return check(name, "error", "Servidor no disponible (" + e.getClass().getSimpleName() + ")",
                    elapsedMillis(startedAt));
        }
    }

    private Map<String, Object> httpCheck(String name, String target) {
        long startedAt = System.nanoTime();
        if (target == null || target.isBlank()) {
            return check(name, "unconfigured", "URL no configurada", elapsedMillis(startedAt));
        }
        try {
            URI uri = URI.create(target);
            if (!("http".equalsIgnoreCase(uri.getScheme()) || "https".equalsIgnoreCase(uri.getScheme()))
                    || uri.getHost() == null) {
                return check(name, "unconfigured", "URL de servicio inválida", elapsedMillis(startedAt));
            }
            HttpRequest request = HttpRequest.newBuilder(uri)
                    .timeout(CHECK_TIMEOUT)
                    .GET()
                    .build();
            HttpResponse<Void> response = httpClient.send(request, HttpResponse.BodyHandlers.discarding());
            int status = response.statusCode();
            if (status < 500) {
                return check(name, "connected", "Servicio responde (HTTP " + status + ")",
                        elapsedMillis(startedAt));
            }
            return check(name, "error", "El servicio respondió HTTP " + status, elapsedMillis(startedAt));
        } catch (Exception e) {
            return check(name, "error", "Servicio no disponible (" + e.getClass().getSimpleName() + ")",
                    elapsedMillis(startedAt));
        }
    }

    private Map<String, Object> configuredCheck(String name, boolean ready, String message) {
        return check(name, ready ? "configured" : "unconfigured",
                ready ? message : "Credenciales OAuth no configuradas", 0);
    }

    private Map<String, Object> check(String name, String status, String message, long latencyMs) {
        Map<String, Object> check = new LinkedHashMap<>();
        check.put("name", name);
        check.put("status", status);
        check.put("message", message);
        check.put("latencyMs", latencyMs);
        return check;
    }

    private boolean configured(String value) {
        return value != null && !value.isBlank() && !"not-configured".equals(value);
    }

    private String appendPath(String baseUrl, String path) {
        return baseUrl == null ? null : baseUrl.replaceAll("/+$", "") + path;
    }

    private long elapsedMillis(long startedAt) {
        return Duration.ofNanos(System.nanoTime() - startedAt).toMillis();
    }

}
