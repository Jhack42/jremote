package org.benchmark.controller.jremote;

import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import io.quarkus.websockets.next.OnClose;
import io.quarkus.websockets.next.OnOpen;
import io.quarkus.websockets.next.OnTextMessage;
import io.quarkus.websockets.next.WebSocket;
import io.quarkus.websockets.next.WebSocketConnection;
import io.smallrye.common.annotation.Blocking;
import io.vertx.core.json.JsonObject;
import jakarta.inject.Inject;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.UserAccount;
import org.benchmark.controller.login.AuthControllerSupport;
import org.benchmark.jremote.JRemoteAgentCredentialService;
import org.benchmark.jremote.JRemoteConnectionSessionService;
import org.benchmark.jremote.JRemoteDeviceAccessService;
import org.benchmark.jremote.JRemoteException;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.jboss.logging.Logger;

import java.net.URI;
import java.util.Arrays;
import java.util.UUID;

@WebSocket(path = "/api/jremote/signaling/{sessionId}/{role}")
public class JRemoteSignalingEndpoint {
    private static final Logger LOG = Logger.getLogger(JRemoteSignalingEndpoint.class);

    @Inject
    WebSocketConnection connection;

    @Inject
    JRemoteSignalingHub hub;

    @Inject
    JRemoteConnectionSessionService sessions;

    @Inject
    JRemoteAgentCredentialService credentials;

    @Inject
    AuthService auth;

    @Inject
    AuthControllerSupport authSupport;

    @Inject
    ObjectMapper objectMapper;

    @ConfigProperty(name = "auth.cors.origins")
    String allowedOrigins;

    @OnOpen
    @Blocking
    void open() {
        UUID sessionId;
        String role = connection.pathParam("role");
        try {
            sessionId = UUID.fromString(connection.pathParam("sessionId"));
            if (!"agent".equals(role) && !"viewer".equals(role)) {
                throw new JRemoteException(400, "Rol de señalización no válido");
            }
            if ("viewer".equals(role)) {
                authorizeOrigin();
                String token = authSupport.tokenFrom(
                        connection.handshakeRequest().header("Authorization"),
                        connection.handshakeRequest().header("Cookie"));
                UserAccount user = auth.currentUser(token)
                        .orElseThrow(() -> new JRemoteException(401, "Debes iniciar sesión"));
                sessions.authorizeViewer(user.id, sessionId);
            } else {
                var device = credentials.authenticate(
                        authSupport.tokenFrom(connection.handshakeRequest().header("Authorization"), null));
                sessions.authorizeAgent(device.id, sessionId);
                sessions.markSignaling(device.id, sessionId);
                hub.join(sessionId, role, connection, new JRemoteDeviceAccessService.ControlAccess(false, null));
                var controlAccess = sessions.authorizeAgent(device.id, sessionId);
                hub.updateControlAccess(sessionId, controlAccess);
                LOG.infof("Canal de señalización autorizado: sessionId=%s role=%s connectionId=%s controlAllowed=%s",
                        sessionId, role, connection.id(), controlAccess.allowed());
                return;
            }
            hub.join(sessionId, role, connection);
            LOG.infof("Canal de señalización autorizado: sessionId=%s role=%s connectionId=%s",
                    sessionId, role, connection.id());
        } catch (IllegalArgumentException e) {
            reject(400, "Identificador de sesión no válido");
        } catch (JRemoteException e) {
            LOG.warnf("Se rechazó señalización JRemote: role=%s status=%d reason=%s",
                    role, e.status(), e.getMessage());
            reject(e.status(), e.getMessage());
        }
    }

    @OnTextMessage
    @Blocking
    void message(String payload) {
        UUID sessionId = UUID.fromString(connection.pathParam("sessionId"));
        String role = connection.pathParam("role");
        if (payload.length() > 900_000) {
            reject(413, "Mensaje de señalización demasiado grande");
            return;
        }

        try {
            JsonNode message = objectMapper.readTree(payload);
            if (message == null || !sessionId.toString().equals(text(message, "sessionId"))) {
                throw new JRemoteException(400, "El mensaje no corresponde a esta sesión");
            }
            String type = text(message, "type");
            boolean allowed = switch (type) {
                case "offer" -> "viewer".equals(role) && validDescription(message, "offer");
                case "answer" -> "agent".equals(role) && validDescription(message, "answer");
                case "ice-candidate" -> validCandidate(message);
                case "peer-state" -> "agent".equals(role) && validPeerState(message);
                case "error" -> "agent".equals(role) && message.path("message").isTextual();
                default -> false;
            };
            if (!allowed) {
                throw new JRemoteException(400, "Mensaje de señalización no válido para este rol");
            }
            if ("ice-candidate".equals(type)) {
                LOG.debugf("Candidato ICE recibido: sessionId=%s role=%s", sessionId, role);
            } else {
                LOG.infof("Señalización recibida: sessionId=%s role=%s type=%s state=%s size=%d",
                        sessionId, role, type, text(message, "state"), payload.length());
            }
            if ("peer-state".equals(type)) {
                if ("connected".equals(text(message, "state"))) {
                    LOG.infof("Peer WebRTC conectado: sessionId=%s role=%s", sessionId, role);
                    sessions.markConnectedForSession(sessionId);
                } else if ("failed".equals(text(message, "state"))) {
                    if (!hub.isConnected(sessionId, "viewer")) {
                        LOG.warnf("Peer WebRTC falló pero el visor ya no está conectado: sessionId=%s",
                                sessionId);
                        return;
                    }
                    String detail = boundedDetail(message.path("message").asText(null));
                    LOG.errorf("Peer WebRTC falló: sessionId=%s role=%s reason=%s",
                            sessionId, role, detail);
                    sessions.markFailedForSession(sessionId, detail);
                    hub.terminate(sessionId, "agent-failure", detail);
                }
            } else if ("error".equals(type)) {
                String detail = boundedDetail(message.path("message").asText(null));
                LOG.errorf("El agente reportó un error: sessionId=%s reason=%s", sessionId, detail);
                sessions.markFailedForSession(sessionId, detail);
                hub.terminate(sessionId, "agent-failure", detail);
            }
            if (!"error".equals(type)
                    && !("peer-state".equals(type) && "failed".equals(text(message, "state")))) {
                hub.relay(sessionId, role, connection, payload);
                if (!"ice-candidate".equals(type)) {
                    LOG.infof("Señalización reenviada: sessionId=%s from=%s type=%s",
                            sessionId, role, type);
                }
            }
        } catch (JRemoteException e) {
            LOG.warnf("Se rechazó mensaje de señalización: sessionId=%s role=%s reason=%s",
                    sessionId, role, e.getMessage());
            reject(e.status(), e.getMessage());
        } catch (JacksonException e) {
            LOG.warnf("JSON de señalización inválido: sessionId=%s role=%s size=%d",
                    sessionId, role, payload.length());
            reject(400, "El mensaje de señalización no contiene JSON válido");
        }
    }

    @OnClose
    @Blocking
    void close() {
        String sessionIdValue = connection.pathParam("sessionId");
        String role = connection.pathParam("role");
        var closeReason = connection.closeReason();
        try {
            UUID sessionId = UUID.fromString(sessionIdValue);
            boolean removed = hub.disconnect(sessionId, role, connection);
            LOG.infof("Canal de señalización cerrado: sessionId=%s role=%s connectionId=%s code=%d reason=%s removed=%s",
                    sessionId, role, connection.id(), closeReason.getCode(), closeReason.getMessage(), removed);
            if (removed) {
                sessions.connectionClosed(sessionId, role);
            }
        } catch (IllegalArgumentException ignored) {
            LOG.warnf("Cierre con identificador de sesión inválido: value=%s role=%s", sessionIdValue, role);
            connection.closeAndAwait();
        }
    }

    private void authorizeOrigin() {
        String origin = connection.handshakeRequest().header("Origin");
        if (origin == null || Arrays.stream(allowedOrigins.split(","))
                .map(String::trim)
                .noneMatch(allowed -> origin.equals(allowed) || sameOrigin(origin, allowed))) {
            throw new JRemoteException(403, "Origen de señalización no permitido");
        }
    }

    private boolean sameOrigin(String origin, String allowed) {
        try {
            URI originUri = URI.create(origin);
            URI allowedUri = URI.create(allowed);
            return originUri.getScheme().equalsIgnoreCase(allowedUri.getScheme())
                    && originUri.getHost().equalsIgnoreCase(allowedUri.getHost())
                    && effectivePort(originUri) == effectivePort(allowedUri);
        } catch (IllegalArgumentException | NullPointerException e) {
            return false;
        }
    }

    private int effectivePort(URI uri) {
        if (uri.getPort() >= 0) {
            return uri.getPort();
        }
        return "https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80;
    }

    private boolean validDescription(JsonNode message, String type) {
        JsonNode description = message.path("description");
        return description.isObject()
                && type.equals(text(description, "type"))
                && description.path("sdp").isTextual()
                && description.path("sdp").asText().length() <= 800_000;
    }

    private boolean validCandidate(JsonNode message) {
        JsonNode candidate = message.path("candidate");
        return candidate.isNull()
                || (candidate.isObject()
                && (!candidate.has("candidate") || candidate.path("candidate").isTextual())
                && (!candidate.has("sdpMid") || candidate.path("sdpMid").isTextual()
                || candidate.path("sdpMid").isNull())
                && (!candidate.has("sdpMLineIndex") || candidate.path("sdpMLineIndex").canConvertToInt()
                || candidate.path("sdpMLineIndex").isNull()));
    }

    private boolean validPeerState(JsonNode message) {
        String state = text(message, "state");
        return "connected".equals(state) || "failed".equals(state);
    }

    private String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        return value != null && value.isTextual() ? value.asText() : null;
    }

    private String boundedDetail(String detail) {
        return detail == null || detail.length() <= 500 ? detail : detail.substring(0, 500);
    }

    private void reject(int status, String reason) {
        LOG.warnf("Cerrando canal de señalización: sessionId=%s role=%s status=%d reason=%s",
                connection.pathParam("sessionId"), connection.pathParam("role"), status, reason);
        connection.sendTextAndAwait(new JsonObject()
                .put("type", "error")
                .put("status", status)
                .put("message", reason)
                .encode());
        connection.closeAndAwait();
    }
}
