package org.benchmark.controller.jremote;

import io.vertx.core.json.JsonObject;
import io.quarkus.websockets.next.WebSocketConnection;
import jakarta.enterprise.context.ApplicationScoped;
import org.jboss.logging.Logger;
import org.benchmark.jremote.JRemoteException;
import org.benchmark.jremote.JRemoteDeviceAccessService;

import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;

@ApplicationScoped
public class JRemoteSignalingHub {
    private static final Logger LOG = Logger.getLogger(JRemoteSignalingHub.class);
    private final ConcurrentMap<UUID, Participants> sessions = new ConcurrentHashMap<>();

    public void join(UUID sessionId, String role, WebSocketConnection connection) {
        join(sessionId, role, connection, new JRemoteDeviceAccessService.ControlAccess(false, null));
    }

    public void join(UUID sessionId, String role, WebSocketConnection connection,
                     JRemoteDeviceAccessService.ControlAccess controlAccess) {
        WebSocketConnection participant = resolveConnection(connection);
        Participants participants = sessions.computeIfAbsent(sessionId, ignored -> new Participants());
        synchronized (participants) {
            WebSocketConnection existing = participants.connection(role);
            if (existing != null && existing.isOpen()) {
                if (!"viewer".equals(role)) {
                    throw new JRemoteException(409, "Ya existe una conexión de señalización para esta sesión");
                }
                existing.sendTextAndAwait("{\"type\":\"close\",\"sessionId\":\"" + sessionId
                        + "\",\"reason\":\"viewer-reconnected\"}");
                existing.closeAndAwait();
            }
            participants.set(role, participant);
            if ("agent".equals(role)) {
                JsonObject authorization = new JsonObject()
                        .put("type", "control-access")
                        .put("sessionId", sessionId.toString())
                        .put("allowed", controlAccess.allowed());
                if (controlAccess.expiresAt() != null) {
                    authorization.put("expiresAt", controlAccess.expiresAt().toEpochMilli());
                }
                participant.sendTextAndAwait(authorization.encode());
            }
            WebSocketConnection peer = participants.connection(role.equals("viewer") ? "agent" : "viewer");
            LOG.infof("Se unió participante de señalización: sessionId=%s role=%s peerConnected=%s",
                    sessionId, role, peer != null && peer.isOpen());
            if (participants.viewer != null && participants.agent != null) {
                String ready = "{\"type\":\"ready\",\"sessionId\":\"" + sessionId + "\"}";
                participants.viewer.sendTextAndAwait(ready);
                participants.agent.sendTextAndAwait(ready);
                LOG.infof("Señalización emparejada: sessionId=%s viewer=%s agent=%s",
                        sessionId, participants.viewer.id(), participants.agent.id());
            }
        }
    }

    public void relay(UUID sessionId, String role, WebSocketConnection sender, String payload) {
        Participants participants = sessions.get(sessionId);
        if (participants == null) {
            throw new JRemoteException(409, "La otra parte de la sesión no está conectada");
        }
        WebSocketConnection target;
        synchronized (participants) {
            if (!sameConnection(participants.connection(role), sender)) {
                throw new JRemoteException(403, "Conexión de señalización no autorizada");
            }
            target = participants.connection(role.equals("viewer") ? "agent" : "viewer");
        }
        if (target == null || !target.isOpen()) {
            LOG.warnf("No se pudo reenviar señalización: sessionId=%s role=%s targetConnected=%s",
                    sessionId, role, target != null);
            throw new JRemoteException(409, "La otra parte de la sesión no está conectada");
        }
        target.sendTextAndAwait(payload);
    }

    public void updateControlAccess(UUID sessionId,
                                   JRemoteDeviceAccessService.ControlAccess controlAccess) {
        Participants participants = sessions.get(sessionId);
        if (participants == null) {
            throw new JRemoteException(409, "La sesión remota ya no está conectada");
        }
        JsonObject authorization = new JsonObject()
                .put("type", "control-access")
                .put("sessionId", sessionId.toString())
                .put("allowed", controlAccess.allowed());
        if (controlAccess.expiresAt() != null) {
            authorization.put("expiresAt", controlAccess.expiresAt().toEpochMilli());
        }
        synchronized (participants) {
            WebSocketConnection agent = participants.agent;
            if (agent == null || !agent.isOpen()) {
                throw new JRemoteException(409, "El agente de la sesión ya no está conectado");
            }
            agent.sendTextAndAwait(authorization.encode());
        }
    }

    public boolean disconnect(UUID sessionId, String role, WebSocketConnection connection) {
        Participants participants = sessions.get(sessionId);
        if (participants == null) {
            return false;
        }
        synchronized (participants) {
            if (!sameConnection(participants.connection(role), connection)) {
                return false;
            }
            participants.set(role, null);
            WebSocketConnection peer = participants.connection(role.equals("viewer") ? "agent" : "viewer");
            if (!"viewer".equals(role) && peer != null && peer.isOpen()) {
                peer.sendTextAndAwait("{\"type\":\"close\",\"sessionId\":\"" + sessionId + "\"}");
            }
            if (participants.viewer == null && participants.agent == null) {
                sessions.remove(sessionId, participants);
            }
            return true;
        }
    }

    public boolean isConnected(UUID sessionId, String role) {
        Participants participants = sessions.get(sessionId);
        if (participants == null) {
            return false;
        }
        synchronized (participants) {
            WebSocketConnection participant = participants.connection(role);
            return participant != null && participant.isOpen();
        }
    }

    public void terminate(UUID sessionId, String reason) {
        terminate(sessionId, reason, null);
    }

    public void terminate(UUID sessionId, String reason, String detail) {
        Participants participants = sessions.get(sessionId);
        if (participants == null) {
            LOG.infof("No hay WebSockets activos al terminar sesión: sessionId=%s reason=%s",
                    sessionId, reason);
            return;
        }
        JsonObject closeMessage = new JsonObject()
                .put("type", "close")
                .put("sessionId", sessionId.toString())
                .put("reason", reason);
        if (detail != null && !detail.isBlank()) {
            closeMessage.put("message", detail.length() > 500 ? detail.substring(0, 500) : detail);
        }
        String message = closeMessage.encode();
        synchronized (participants) {
            LOG.infof("Terminando señalización: sessionId=%s reason=%s viewerConnected=%s agentConnected=%s",
                    sessionId,
                    reason,
                    participants.viewer != null && participants.viewer.isOpen(),
                    participants.agent != null && participants.agent.isOpen());
            sendIfOpen(participants.viewer, message);
            sendIfOpen(participants.agent, message);
        }
    }

    private WebSocketConnection resolveConnection(WebSocketConnection connection) {
        String connectionId = connection.id();
        return connection.getOpenConnections().stream()
                .filter(openConnection -> Objects.equals(openConnection.id(), connectionId))
                .findFirst()
                .orElseThrow(() -> new JRemoteException(500,
                        "No se pudo registrar la conexión WebSocket."));
    }

    private boolean sameConnection(WebSocketConnection first, WebSocketConnection second) {
        return first != null && second != null && Objects.equals(first.id(), second.id());
    }

    private void sendIfOpen(WebSocketConnection connection, String message) {
        if (connection != null && connection.isOpen()) {
            connection.sendTextAndAwait(message);
        }
    }

    private static final class Participants {
        private WebSocketConnection viewer;
        private WebSocketConnection agent;

        private WebSocketConnection connection(String role) {
            return role.equals("viewer") ? viewer : agent;
        }

        private void set(String role, WebSocketConnection connection) {
            if (role.equals("viewer")) {
                viewer = connection;
            } else {
                agent = connection;
            }
        }
    }
}
