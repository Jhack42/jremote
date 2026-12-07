package org.benchmark.jremote;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.transaction.Transactional;
import org.benchmark.controller.jremote.JRemoteDtos.ConnectionResponse;
import org.benchmark.controller.jremote.JRemoteDtos.RemoteSessionResponse;
import org.jboss.logging.Logger;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@ApplicationScoped
public class JRemoteConnectionSessionService {
    private static final Logger LOG = Logger.getLogger(JRemoteConnectionSessionService.class);
    private static final List<String> ACTIVE_STATUSES = List.of("REQUESTED", "SIGNALING", "CONNECTED");

    @Inject
    EntityManager entityManager;

    @Inject
    JRemoteDeviceAccessService accessService;

    public record PendingSession(UUID publicId) {
    }

    @Transactional
    public RemoteSessionResponse create(long userId, UUID targetPublicId) {
        List<Long> deviceIds = entityManager.createQuery(
                        "SELECT d.id FROM JRemoteDevice d WHERE d.publicId = :publicId",
                        Long.class)
                .setParameter("publicId", targetPublicId)
                .setMaxResults(1)
                .getResultList();
        if (deviceIds.isEmpty()) {
            throw new JRemoteException(404, "Dispositivo no encontrado");
        }

        JRemoteDevice device = entityManager.find(
                JRemoteDevice.class, deviceIds.getFirst(), LockModeType.PESSIMISTIC_WRITE);
        accessService.requireAtLeast(userId, device, JRemoteDevicePermission.VIEW);
        if (!device.enabled || device.status != JRemoteDeviceStatus.ONLINE) {
            throw new JRemoteException(409, "El dispositivo no está disponible para una sesión remota");
        }

        Long activeSessions = entityManager.createQuery(
                        "SELECT COUNT(s) FROM JRemoteConnectionSession s " +
                                "WHERE s.targetDeviceId = :deviceId AND s.status IN :statuses",
                        Long.class)
                .setParameter("deviceId", device.id)
                .setParameter("statuses", ACTIVE_STATUSES)
                .getSingleResult();
        if (activeSessions > 0) {
            throw new JRemoteException(409, "El dispositivo ya tiene una sesión remota activa");
        }

        Instant now = Instant.now();
        JRemoteConnectionSession session = new JRemoteConnectionSession();
        session.publicId = UUID.randomUUID();
        session.requesterUserId = userId;
        session.targetDeviceId = device.id;
        session.status = "REQUESTED";
        session.transport = "WEBRTC";
        session.createdAt = now;
        entityManager.persist(session);
        entityManager.flush();
        LOG.infof("Sesión remota creada: sessionId=%s devicePublicId=%s",
                session.publicId, device.publicId);
        return toResponse(session, device);
    }

    @Transactional
    public RemoteSessionResponse get(long userId, UUID publicId) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        JRemoteDevice device = requireViewer(session, userId);
        return toResponse(session, device);
    }

    @Transactional
    public List<ConnectionResponse> listRecent(long userId) {
        List<JRemoteConnectionSession> sessions = entityManager.createQuery(
                        "SELECT s FROM JRemoteConnectionSession s " +
                                "WHERE s.requesterUserId = :userId ORDER BY s.createdAt DESC",
                        JRemoteConnectionSession.class)
                .setParameter("userId", userId)
                .setMaxResults(50)
                .getResultList();
        return sessions.stream().map(session -> {
            JRemoteDevice device = entityManager.find(JRemoteDevice.class, session.targetDeviceId);
            Instant endedAt = session.endedAt == null ? Instant.now() : session.endedAt;
            Long duration = session.connectedAt == null
                    ? null
                    : Math.max(0, endedAt.getEpochSecond() - session.connectedAt.getEpochSecond());
            return new ConnectionResponse(session.publicId.toString(), "Navegador",
                    device.publicId.toString(), device.deviceName, session.createdAt, duration,
                    apiStatus(session.status));
        }).toList();
    }

    @Transactional
    public List<PendingSession> pendingForAgent(JRemoteDevice device) {
        return entityManager.createQuery(
                        "SELECT s FROM JRemoteConnectionSession s " +
                                "WHERE s.targetDeviceId = :deviceId " +
                                "AND s.status IN ('REQUESTED', 'SIGNALING') ORDER BY s.createdAt",
                        JRemoteConnectionSession.class)
                .setParameter("deviceId", device.id)
                .getResultList()
                .stream()
                .map(session -> new PendingSession(session.publicId))
                .toList();
    }

    @Transactional
    public void authorizeViewer(long userId, UUID publicId) {
        requireViewer(findByPublicId(publicId), userId);
    }

    @Transactional
    public JRemoteDeviceAccessService.ControlAccess authorizeAgent(long deviceId, UUID publicId) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        if (!session.targetDeviceId.equals(deviceId) || isTerminal(session.status)) {
            throw new JRemoteException(404, "Sesión remota no disponible");
        }
        JRemoteDevice device = entityManager.find(JRemoteDevice.class, session.targetDeviceId);
        if (device == null) {
            throw new JRemoteException(404, "Sesión remota no disponible");
        }
        return accessService.controlAccess(session.requesterUserId, device);
    }

    @Transactional
    public List<UUID> terminateForAccessChange(UUID devicePublicId, long userId) {
        List<Long> deviceIds = entityManager.createQuery(
                        "SELECT d.id FROM JRemoteDevice d WHERE d.publicId = :publicId",
                        Long.class)
                .setParameter("publicId", devicePublicId)
                .setMaxResults(1)
                .getResultList();
        if (deviceIds.isEmpty()) {
            return List.of();
        }
        List<JRemoteConnectionSession> activeSessions = entityManager.createQuery(
                        "SELECT s FROM JRemoteConnectionSession s " +
                                "WHERE s.targetDeviceId = :deviceId AND s.requesterUserId = :userId " +
                                "AND s.status IN :statuses",
                        JRemoteConnectionSession.class)
                .setParameter("deviceId", deviceIds.getFirst())
                .setParameter("userId", userId)
                .setParameter("statuses", ACTIVE_STATUSES)
                .getResultList();
        Instant now = Instant.now();
        for (JRemoteConnectionSession session : activeSessions) {
            session.status = session.connectedAt == null ? "CANCELLED" : "DISCONNECTED";
            session.terminationReason = "ACCESS_REVOKED";
            session.endedAt = now;
        }
        return activeSessions.stream().map(session -> session.publicId).toList();
    }

    @Transactional
    public void markSignaling(long deviceId, UUID publicId) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        if (!session.targetDeviceId.equals(deviceId) || isTerminal(session.status)) {
            throw new JRemoteException(404, "Sesión remota no disponible");
        }
        if ("REQUESTED".equals(session.status)) {
            session.status = "SIGNALING";
        }
        session.terminationReason = null;
    }

    @Transactional
    public void markConnected(long deviceId, UUID publicId) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        if (session.targetDeviceId.equals(deviceId) && !isTerminal(session.status)) {
            session.status = "CONNECTED";
            session.terminationReason = null;
            if (session.connectedAt == null) {
                session.connectedAt = Instant.now();
            }
        }
    }

    @Transactional
    public void markConnectedForSession(UUID publicId) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        if (!isTerminal(session.status)) {
            session.status = "CONNECTED";
            session.terminationReason = null;
            if (session.connectedAt == null) {
                session.connectedAt = Instant.now();
            }
        }
    }

    @Transactional
    public void markFailed(long deviceId, UUID publicId, String reason) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        if (session.targetDeviceId.equals(deviceId) && !isTerminal(session.status)) {
            session.status = "FAILED";
            session.failureReason = safeReason(reason);
            session.endedAt = Instant.now();
        }
    }

    @Transactional
    public void markFailedForSession(UUID publicId, String reason) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        if (!isTerminal(session.status)) {
            session.status = "FAILED";
            session.failureReason = safeReason(reason);
            session.endedAt = Instant.now();
        }
    }

    @Transactional
    public void end(long userId, UUID publicId) {
        JRemoteConnectionSession session = findByPublicId(publicId);
        requireViewer(session, userId);
        if (!isTerminal(session.status)) {
            session.status = session.connectedAt == null ? "CANCELLED" : "DISCONNECTED";
            session.terminationReason = "USER_ENDED";
            session.endedAt = Instant.now();
        }
    }

    @Transactional
    public List<UUID> endAll(long userId) {
        List<JRemoteConnectionSession> activeSessions = entityManager.createQuery(
                        "SELECT s FROM JRemoteConnectionSession s " +
                                "WHERE s.requesterUserId = :userId AND s.status IN :statuses",
                        JRemoteConnectionSession.class)
                .setParameter("userId", userId)
                .setParameter("statuses", ACTIVE_STATUSES)
                .getResultList();
        Instant now = Instant.now();
        for (JRemoteConnectionSession session : activeSessions) {
            session.status = session.connectedAt == null ? "CANCELLED" : "DISCONNECTED";
            session.terminationReason = "USER_ENDED";
            session.endedAt = now;
        }
        return activeSessions.stream().map(session -> session.publicId).toList();
    }

    @Transactional
    public void connectionClosed(UUID publicId, String role) {
        JRemoteConnectionSession session = findByPublicIdOrNull(publicId);
        if (session == null || isTerminal(session.status)) {
            return;
        }
        if ("viewer".equals(role)) {
            session.status = session.connectedAt == null ? "REQUESTED" : "SIGNALING";
            session.terminationReason = "VIEWER_RECONNECTING";
            session.endedAt = null;
            return;
        }
        session.status = session.connectedAt == null ? "FAILED" : "DISCONNECTED";
        session.terminationReason = "AGENT_DISCONNECTED";
        session.endedAt = Instant.now();
    }

    private JRemoteDevice requireViewer(JRemoteConnectionSession session, long userId) {
        if (!session.requesterUserId.equals(userId)) {
            throw new JRemoteException(404, "Sesión remota no disponible");
        }
        JRemoteDevice device = entityManager.find(JRemoteDevice.class, session.targetDeviceId);
        if (device == null) {
            throw new JRemoteException(404, "Sesión remota no disponible");
        }
        accessService.requireAtLeast(userId, device, JRemoteDevicePermission.VIEW);
        return device;
    }

    private JRemoteConnectionSession findByPublicId(UUID publicId) {
        JRemoteConnectionSession session = findByPublicIdOrNull(publicId);
        if (session == null) {
            throw new JRemoteException(404, "Sesión remota no encontrada");
        }
        return session;
    }

    private JRemoteConnectionSession findByPublicIdOrNull(UUID publicId) {
        if (publicId == null) {
            return null;
        }
        List<JRemoteConnectionSession> sessions = entityManager.createQuery(
                        "SELECT s FROM JRemoteConnectionSession s WHERE s.publicId = :publicId",
                        JRemoteConnectionSession.class)
                .setParameter("publicId", publicId)
                .setMaxResults(1)
                .getResultList();
        return sessions.isEmpty() ? null : sessions.getFirst();
    }

    private RemoteSessionResponse toResponse(JRemoteConnectionSession session, JRemoteDevice device) {
        return new RemoteSessionResponse(session.publicId.toString(), device.publicId.toString(),
                device.deviceName, device.operatingSystem.name(), apiStatus(session.status), session.createdAt,
                accessService.accessLabel(session.requesterUserId, device));
    }

    private String apiStatus(String status) {
        return switch (status) {
            case "CONNECTED" -> "connected";
            case "DISCONNECTED", "CANCELLED", "REJECTED" -> "disconnected";
            case "FAILED" -> "failed";
            default -> "connecting";
        };
    }

    private boolean isTerminal(String status) {
        return status.equals("DISCONNECTED") || status.equals("FAILED")
                || status.equals("REJECTED") || status.equals("CANCELLED");
    }

    private String safeReason(String reason) {
        if (reason == null || reason.isBlank()) {
            return "La conexión WebRTC no pudo establecerse";
        }
        return reason.length() > 250 ? reason.substring(0, 250) : reason;
    }
}
