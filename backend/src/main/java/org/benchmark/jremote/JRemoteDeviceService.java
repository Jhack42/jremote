package org.benchmark.jremote;

import io.quarkus.scheduler.Scheduled;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.transaction.Transactional;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.UUID;

@ApplicationScoped
public class JRemoteDeviceService {
    @Inject
    EntityManager entityManager;

    @Inject
    JRemoteDeviceAccessService accessService;

    @Inject
    JRemoteAgentCredentialService credentialService;

    @ConfigProperty(name = "jremote.device.offline-after", defaultValue = "PT90S")
    Duration offlineAfter;

    public record VisibleDevice(JRemoteDevice device, String permission) {
    }

    public record Registration(JRemoteDevice device, JRemoteAgentCredentialService.IssuedCredential credential,
                               boolean alreadyRegistered) {
    }

    @Transactional
    public Registration register(long ownerUserId, String name, String hostname, String operatingSystem,
                                 String osVersion, String architecture, String agentVersion,
                                 String installationId) {
        String normalizedName = requiredText(name, 150, "El nombre del dispositivo es requerido");
        String normalizedHostname = optionalText(hostname, 255, "El hostname no puede superar 255 caracteres");
        JRemoteOperatingSystem parsedOperatingSystem = parseOperatingSystem(operatingSystem);
        String normalizedInstallationId = normalizeInstallationId(installationId);
        if (normalizedInstallationId != null) {
            String lockKey = ownerUserId + ":" + normalizedInstallationId;
            entityManager.createNativeQuery(
                            "SELECT pg_advisory_xact_lock(hashtextextended(:lockKey, 0))")
                    .setParameter("lockKey", lockKey)
                    .getSingleResult();
            List<JRemoteDevice> existing = entityManager.createQuery(
                            "SELECT d FROM JRemoteDevice d " +
                                    "WHERE d.ownerUserId = :ownerUserId AND d.installationId = :installationId",
                            JRemoteDevice.class)
                    .setParameter("ownerUserId", ownerUserId)
                    .setParameter("installationId", normalizedInstallationId)
                    .setMaxResults(1)
                    .getResultList();
            if (!existing.isEmpty()) {
                JRemoteDevice device = existing.getFirst();
                updateOperatingSystem(device, parsedOperatingSystem, osVersion);
                return new Registration(device, null, true);
            }
            if (normalizedHostname != null) {
                List<JRemoteDevice> legacy = entityManager.createQuery(
                                "SELECT d FROM JRemoteDevice d " +
                                        "WHERE d.ownerUserId = :ownerUserId AND d.installationId IS NULL " +
                                        "AND d.hostname = :hostname AND d.operatingSystem = :operatingSystem",
                                JRemoteDevice.class)
                        .setParameter("ownerUserId", ownerUserId)
                        .setParameter("hostname", normalizedHostname)
                        .setParameter("operatingSystem", parsedOperatingSystem)
                        .setMaxResults(2)
                        .getResultList();
                if (legacy.size() == 1) {
                    JRemoteDevice device = legacy.getFirst();
                    device.installationId = normalizedInstallationId;
                    device.updatedAt = Instant.now();
                    updateOperatingSystem(device, parsedOperatingSystem, osVersion);
                    entityManager.flush();
                    return new Registration(device, null, true);
                }
                if (legacy.size() > 1) {
                    throw new JRemoteException(409,
                            "Hay varios dispositivos antiguos con este hostname. Selecciona cuál asociar antes de continuar.");
                }
            }
        }

        JRemoteDevice device = new JRemoteDevice();
        device.publicId = UUID.randomUUID();
        device.ownerUserId = ownerUserId;
        device.deviceName = normalizedName;
        device.hostname = normalizedHostname;
        device.installationId = normalizedInstallationId;
        device.operatingSystem = parsedOperatingSystem;
        device.osVersion = optionalText(osVersion, 100, "La versión del sistema operativo no puede superar 100 caracteres");
        device.architecture = optionalText(architecture, 50, "La arquitectura no puede superar 50 caracteres");
        device.agentVersion = optionalText(agentVersion, 50, "La versión del agente no puede superar 50 caracteres");
        device.status = JRemoteDeviceStatus.OFFLINE;
        device.enabled = true;
        device.createdAt = Instant.now();
        device.updatedAt = device.createdAt;

        entityManager.persist(device);
        entityManager.flush();
        return new Registration(device, credentialService.issue(device, "initial"), false);
    }

    private void updateOperatingSystem(
            JRemoteDevice device,
            JRemoteOperatingSystem operatingSystem,
            String osVersion) {
        String normalizedOsVersion = optionalText(
                osVersion, 100, "La versión del sistema operativo no puede superar 100 caracteres");
        if (normalizedOsVersion == null) {
            return;
        }
        if (device.operatingSystem != operatingSystem
                || !normalizedOsVersion.equals(device.osVersion)) {
            device.operatingSystem = operatingSystem;
            device.osVersion = normalizedOsVersion;
            device.updatedAt = Instant.now();
        }
    }

    private String normalizeInstallationId(String installationId) {
        if (installationId == null || installationId.isBlank()) {
            return null;
        }
        String normalized = installationId.trim();
        if (!normalized.matches("[0-9a-f]{64}")) {
            throw new JRemoteException(400, "La identidad estable del agente no tiene un formato válido");
        }
        return normalized;
    }

    @Transactional
    public List<VisibleDevice> listVisible(long userId) {
        Instant now = Instant.now();
        List<JRemoteDevice> devices = entityManager.createQuery(
                        "SELECT d FROM JRemoteDevice d WHERE d.ownerUserId = :userId " +
                                "OR d.id IN (SELECT a.deviceId FROM JRemoteDeviceAccess a " +
                                "WHERE a.userId = :userId AND a.revokedAt IS NULL " +
                                "AND (a.expiresAt IS NULL OR a.expiresAt > :now)) " +
                                "ORDER BY d.updatedAt DESC",
                        JRemoteDevice.class)
                .setParameter("userId", userId)
                .setParameter("now", now)
                .getResultList();
        return devices.stream()
                .map(device -> new VisibleDevice(device, accessService.accessLabel(userId, device)))
                .toList();
    }

    @Transactional
    public VisibleDevice get(long userId, UUID publicId) {
        JRemoteDevice device = findByPublicId(publicId);
        accessService.requireAtLeast(userId, device, JRemoteDevicePermission.VIEW);
        return new VisibleDevice(device, accessService.accessLabel(userId, device));
    }

    @Transactional
    public VisibleDevice update(long userId, UUID publicId, String name, String hostname) {
        JRemoteDevice device = findByPublicId(publicId);
        accessService.requireAtLeast(userId, device, JRemoteDevicePermission.ADMIN);
        if (name == null && hostname == null) {
            throw new JRemoteException(400, "Indica al menos un campo para actualizar");
        }
        if (name != null) {
            device.deviceName = requiredText(name, 150, "El nombre del dispositivo es requerido");
        }
        if (hostname != null) {
            device.hostname = optionalText(hostname, 255, "El hostname no puede superar 255 caracteres");
        }
        device.updatedAt = Instant.now();
        return new VisibleDevice(device, accessService.accessLabel(userId, device));
    }

    @Transactional
    public VisibleDevice setEnabled(long userId, UUID publicId, boolean enabled) {
        JRemoteDevice device = findByPublicId(publicId);
        accessService.requireAtLeast(userId, device, JRemoteDevicePermission.ADMIN);
        device.enabled = enabled;
        if (!enabled) {
            device.status = JRemoteDeviceStatus.OFFLINE;
        }
        device.updatedAt = Instant.now();
        return new VisibleDevice(device, accessService.accessLabel(userId, device));
    }

    @Transactional
    public JRemoteAgentCredentialService.IssuedCredential issueCredential(
            long userId, UUID publicId, String name) {
        JRemoteDevice device = findByPublicId(publicId);
        accessService.requireOwner(userId, device);
        return credentialService.issue(device, name);
    }

    @Transactional
    public void revokeCredential(long userId, UUID publicId, long credentialId) {
        JRemoteDevice device = findByPublicId(publicId);
        accessService.requireOwner(userId, device);
        credentialService.revoke(device.id, credentialId);
    }

    @Transactional
    public JRemoteDevice heartbeat(String token, JRemoteDeviceStatus requestedStatus) {
        if (requestedStatus != JRemoteDeviceStatus.ONLINE
                && requestedStatus != JRemoteDeviceStatus.BUSY
                && requestedStatus != JRemoteDeviceStatus.OFFLINE) {
            throw new JRemoteException(400, "Estado de heartbeat no válido");
        }
        JRemoteDevice device = credentialService.authenticate(token);
        Instant now = Instant.now();
        device.lastSeenAt = now;
        device.status = requestedStatus;
        device.updatedAt = now;
        return device;
    }

    @Scheduled(every = "{jremote.device.offline-check-interval}")
    @Transactional
    void markStaleDevicesOffline() {
        if (offlineAfter.isZero() || offlineAfter.isNegative()) {
            throw new IllegalStateException("jremote.device.offline-after debe ser positivo");
        }
        Instant deadline = Instant.now().minus(offlineAfter);
        entityManager.createQuery(
                        "UPDATE JRemoteDevice d SET d.status = :offline " +
                                "WHERE d.enabled = TRUE AND d.status IN (:online, :busy) " +
                                "AND (d.lastSeenAt IS NULL OR d.lastSeenAt < :deadline)")
                .setParameter("offline", JRemoteDeviceStatus.OFFLINE)
                .setParameter("online", JRemoteDeviceStatus.ONLINE)
                .setParameter("busy", JRemoteDeviceStatus.BUSY)
                .setParameter("deadline", deadline)
                .executeUpdate();
    }

    private JRemoteDevice findByPublicId(UUID publicId) {
        if (publicId == null) {
            throw new JRemoteException(400, "Identificador de dispositivo inválido");
        }
        List<JRemoteDevice> devices = entityManager.createQuery(
                        "SELECT d FROM JRemoteDevice d WHERE d.publicId = :publicId", JRemoteDevice.class)
                .setParameter("publicId", publicId)
                .setMaxResults(1)
                .getResultList();
        if (devices.isEmpty()) {
            throw new JRemoteException(404, "Dispositivo no encontrado");
        }
        return devices.getFirst();
    }

    private JRemoteOperatingSystem parseOperatingSystem(String value) {
        if (value == null || value.isBlank()) {
            throw new JRemoteException(400, "El sistema operativo es requerido");
        }
        try {
            return JRemoteOperatingSystem.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new JRemoteException(400, "Sistema operativo no válido");
        }
    }

    private String requiredText(String value, int maxLength, String missingMessage) {
        if (value == null || value.isBlank()) {
            throw new JRemoteException(400, missingMessage);
        }
        String normalized = value.trim();
        if (normalized.length() > maxLength) {
            throw new JRemoteException(400, "El campo supera la longitud permitida");
        }
        return normalized;
    }

    private String optionalText(String value, int maxLength, String invalidMessage) {
        if (value == null || value.isBlank()) {
            return null;
        }
        String normalized = value.trim();
        if (normalized.length() > maxLength) {
            throw new JRemoteException(400, invalidMessage);
        }
        return normalized;
    }
}
