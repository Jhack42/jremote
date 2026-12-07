package org.benchmark.controller.jremote;

import io.quarkus.websockets.next.WebSocketConnection;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.time.Instant;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JRemoteSignalingHubTest {
    @Test
    void agentReceivesControlAccessDirectlyFromTheHub() {
        var hub = new JRemoteSignalingHub();
        var agent = new SocketHandle("agent-control");
        var sessionId = java.util.UUID.randomUUID();

        hub.join(
                sessionId,
                "agent",
                agent.contextual(),
                new org.benchmark.jremote.JRemoteDeviceAccessService.ControlAccess(
                        true, Instant.parse("2030-01-01T00:00:00Z")));

        assertTrue(agent.messages().stream().anyMatch(message ->
                message.contains("\"type\":\"control-access\"")
                        && message.contains("\"allowed\":true")
                        && message.contains("\"expiresAt\":")));
    }

    @Test
    void routesReadyAndEndMessagesToRegisteredSocketHandles() {
        var hub = new JRemoteSignalingHub();
        var viewer = new SocketHandle("viewer-1");
        var agent = new SocketHandle("agent-1");
        var sessionId = java.util.UUID.randomUUID();

        hub.join(sessionId, "viewer", viewer.contextual());
        hub.join(sessionId, "agent", agent.contextual());

        assertTrue(viewer.messages().stream().anyMatch(message -> message.contains("\"type\":\"ready\"")));
        assertTrue(agent.messages().stream().anyMatch(message -> message.contains("\"type\":\"ready\"")));

        hub.terminate(sessionId, "session-ended");

        assertTrue(viewer.messages().stream().anyMatch(message -> message.contains("\"reason\":\"session-ended\"")));
        assertTrue(agent.messages().stream().anyMatch(message -> message.contains("\"reason\":\"session-ended\"")));

        hub.terminate(sessionId, "agent-failure", "Captura de pantalla fallida: no se encontró display");

        assertTrue(viewer.messages().stream()
                .anyMatch(message -> message.contains("\"message\":\"Captura de pantalla fallida")));
        assertTrue(agent.messages().stream()
                .anyMatch(message -> message.contains("\"message\":\"Captura de pantalla fallida")));
    }

    @Test
    void viewerReconnectReplacesOldSocketWithoutStaleCloseClearingNewOne() {
        var hub = new JRemoteSignalingHub();
        var previousViewer = new SocketHandle("viewer-old");
        var currentViewer = new SocketHandle("viewer-new");
        var agent = new SocketHandle("agent-1");
        var sessionId = java.util.UUID.randomUUID();

        hub.join(sessionId, "viewer", previousViewer.contextual());
        hub.join(sessionId, "agent", agent.contextual());
        hub.join(sessionId, "viewer", currentViewer.contextual());

        assertFalse(previousViewer.isOpen());
        assertFalse(hub.disconnect(sessionId, "viewer", previousViewer.contextual()));
        assertTrue(hub.isConnected(sessionId, "viewer"));
        assertTrue(currentViewer.messages().stream().anyMatch(message -> message.contains("\"type\":\"ready\"")));
    }

    private static final class SocketHandle {
        private final String id;
        private final AtomicBoolean open = new AtomicBoolean(true);
        private final List<String> messages = new ArrayList<>();
        private final AtomicReference<WebSocketConnection> rawReference = new AtomicReference<>();
        private final WebSocketConnection raw;
        private final WebSocketConnection contextual;

        private SocketHandle(String id) {
            this.id = id;
            raw = connectionProxy((proxy, methodName, args) -> {
                if ("getOpenConnections".equals(methodName)) return Set.of(rawReference.get());
                return handle(methodName, args);
            });
            rawReference.set(raw);
            contextual = connectionProxy((proxy, methodName, args) -> {
                if ("getOpenConnections".equals(methodName)) return Set.of(rawReference.get());
                return handle(methodName, args);
            });
        }

        private WebSocketConnection contextual() {
            return contextual;
        }

        private List<String> messages() {
            return messages;
        }

        private boolean isOpen() {
            return open.get();
        }

        private Object handle(String method, Object[] args) {
            return switch (method) {
                case "id" -> id;
                case "isOpen" -> open.get();
                case "isClosed" -> !open.get();
                case "sendTextAndAwait" -> {
                    messages.add((String) args[0]);
                    yield null;
                }
                case "closeAndAwait" -> {
                    open.set(false);
                    yield null;
                }
                default -> null;
            };
        }

        private WebSocketConnection connectionProxy(SocketInvocation handler) {
            return (WebSocketConnection) Proxy.newProxyInstance(
                    WebSocketConnection.class.getClassLoader(),
                    new Class<?>[]{WebSocketConnection.class},
                    (proxy, method, args) -> {
                        if ("equals".equals(method.getName())) return proxy == args[0];
                        if ("hashCode".equals(method.getName())) return System.identityHashCode(proxy);
                        if ("toString".equals(method.getName())) return "SocketHandle[" + id + "]";
                        return handler.invoke(proxy, method.getName(), args);
                    });
        }
    }

    @FunctionalInterface
    private interface SocketInvocation {
        Object invoke(Object proxy, String methodName, Object[] args) throws Throwable;
    }
}
