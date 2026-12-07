package org.benchmark.jremote;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.TypedQuery;
import jakarta.transaction.Transactional;
import org.benchmark.auth.UserAccount;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@ApplicationScoped
public class JRemoteDeviceAccessService {
    @Inject
    EntityManager entityManager;

    public record AccessEntry(Long id, long userId, String permission, Instant grantedAt,
                              Instant expiresAt, boolean owner) {
    }

    public record ControlAccess(boolean allowed, Instant expiresAt) {
    }

    public String accessLabel(long userId, JRemoteDevice device) {
        if (device.ownerUserId == userId) {
            return "OWNER";
        }
        return permissionFor(userId, device)
                .map(Enum::name)
                .orElseThrow(() -> new JRemoteException(403, "No tienes acceso a este dispositivo"));
    }

    public void requireAtLeast(long userId, JRemoteDevice device, JRemoteDevicePermission required) {
        if (device.ownerUserId == userId) {
            return;
        }
        JRemoteDevicePermission permission = permissionFor(userId, device)
                .orElseThrow(() -> new JRemoteException(403, "No tienes acceso a este dispositivo"));
        if (!permission.includes(required)) {
            throw new JRemoteException(403, "No tienes permisos suficientes para esta operación");
        }
    }

    public ControlAccess controlAccess(long userId, JRemoteDevice device) {
        if (device.ownerUserId == userId) {
            return new ControlAccess(true, null);
        }
        List<JRemoteDeviceAccess> grants = entityManager.createQuery(
                        "SELECT a FROM JRemoteDeviceAccess a " +
                                "WHERE a.deviceId = :deviceId AND a.userId = :userId " +
                                "AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt > :now)",
                        JRemoteDeviceAccess.class)
                .setParameter("deviceId", device.id)
                .setParameter("userId", userId)
                .setParameter("now", Instant.now())
                .setMaxResults(1)
                .getResultList();
        if (grants.isEmpty()) {
            return new ControlAccess(false, null);
        }
        JRemoteDeviceAccess grant = grants.getFirst();
        return new ControlAccess(grant.permission.includes(JRemoteDevicePermission.CONTROL),
                grant.expiresAt);
    }

    public void requireOwner(long userId, JRemoteDevice device) {
        if (device.ownerUserId != userId) {
            throw new JRemoteException(403, "Solo el propietario puede administrar las credenciales");
        }
    }

    @Transactional
    public List<AccessEntry> listAccess(long actorUserId, UUID publicId) {
        JRemoteDevice device = findDevice(publicId, false);
        requireAdministrator(actorUserId, device);

        Instant now = Instant.now();
        List<JRemoteDeviceAccess> grants = entityManager.createQuery(
                        "SELECT a FROM JRemoteDeviceAccess a " +
                                "WHERE a.deviceId = :deviceId AND a.userId <> :ownerId " +
                                "AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt > :now) " +
                                "ORDER BY a.grantedAt",
                        JRemoteDeviceAccess.class)
                .setParameter("deviceId", device.id)
                .setParameter("ownerId", device.ownerUserId)
                .setParameter("now", now)
                .getResultList();

        List<AccessEntry> entries = new ArrayList<>();
        entries.add(new AccessEntry(null, device.ownerUserId, "OWNER", device.createdAt, null, true));
        grants.stream().map(JRemoteDeviceAccessService::toEntry).forEach(entries::add);
        return List.copyOf(entries);
    }

    @Transactional
    public AccessEntry getUserAccess(long actorUserId, UUID publicId, long targetUserId) {
        if (targetUserId <= 0) {
            throw new JRemoteException(400, "Identificador de usuario inválido");
        }
        JRemoteDevice device = findDevice(publicId, false);
        requireAdministrator(actorUserId, device);
        if (entityManager.find(UserAccount.class, targetUserId) == null) {
            throw new JRemoteException(404, "Usuario no encontrado");
        }
        if (targetUserId == device.ownerUserId) {
            return new AccessEntry(null, device.ownerUserId, "OWNER", device.createdAt, null, true);
        }
        return findActiveGrant(device.id, targetUserId, Instant.now())
                .map(JRemoteDeviceAccessService::toEntry)
                .orElseThrow(() -> new JRemoteException(404, "El usuario no tiene acceso vigente"));
    }

    @Transactional
    public AccessEntry share(long actorUserId, UUID publicId, long targetUserId,
                             String permissionName, Instant expiresAt) {
        if (targetUserId <= 0) {
            throw new JRemoteException(400, "Identificador de usuario inválido");
        }
        JRemoteDevice device = findDevice(publicId, true);
        requireAdministrator(actorUserId, device);
        if (targetUserId == device.ownerUserId) {
            throw new JRemoteException(409, "El propietario ya tiene acceso implícito");
        }
        if (entityManager.find(UserAccount.class, targetUserId) == null) {
            throw new JRemoteException(404, "Usuario no encontrado");
        }

        JRemoteDevicePermission permission = parsePermission(permissionName);
        requireCanGrantAdmin(actorUserId, device, permission);

        List<JRemoteDeviceAccess> previousGrants = entityManager.createQuery(
                        "SELECT a FROM JRemoteDeviceAccess a " +
                                "WHERE a.deviceId = :deviceId AND a.userId = :userId AND a.revokedAt IS NULL",
                        JRemoteDeviceAccess.class)
                .setParameter("deviceId", device.id)
                .setParameter("userId", targetUserId)
                .setLockMode(LockModeType.PESSIMISTIC_WRITE)
                .getResultList();
        Instant now = Instant.now();
        validateExpiry(expiresAt, now);
        for (JRemoteDeviceAccess previous : previousGrants) {
            if (previous.expiresAt == null || previous.expiresAt.isAfter(now)) {
                throw new JRemoteException(409, "El usuario ya tiene acceso; modifica el permiso existente");
            }
            previous.revokedAt = previous.expiresAt;
        }
        if (!previousGrants.isEmpty()) {
            entityManager.flush();
        }

        Instant grantedAt = Instant.now();
        validateExpiry(expiresAt, grantedAt);
        JRemoteDeviceAccess grant = new JRemoteDeviceAccess();
        grant.deviceId = device.id;
        grant.userId = targetUserId;
        grant.grantedBy = actorUserId;
        grant.permission = permission;
        grant.grantedAt = grantedAt;
        grant.expiresAt = expiresAt;
        entityManager.persist(grant);
        entityManager.flush();
        return toEntry(grant);
    }

    @Transactional
    public AccessEntry updateAccess(long actorUserId, UUID publicId, long accessId,
                                    String permissionName, Instant expiresAt) {
        if (accessId <= 0) {
            throw new JRemoteException(400, "Identificador de permiso inválido");
        }
        JRemoteDevice device = findDevice(publicId, true);
        requireAdministrator(actorUserId, device);
        JRemoteDeviceAccess grant = findGrantForUpdate(device.id, accessId);
        Instant now = Instant.now();
        validateExpiry(expiresAt, now);
        requireActiveGrant(grant, now);
        if (grant.userId == device.ownerUserId) {
            throw new JRemoteException(409, "El propietario tiene acceso implícito");
        }

        JRemoteDevicePermission permission = parsePermission(permissionName);
        requireCanGrantAdmin(actorUserId, device, permission);
        grant.permission = permission;
        grant.expiresAt = expiresAt;
        entityManager.flush();
        return toEntry(grant);
    }

    @Transactional
    public AccessEntry revokeAccess(long actorUserId, UUID publicId, long accessId) {
        if (accessId <= 0) {
            throw new JRemoteException(400, "Identificador de permiso inválido");
        }
        JRemoteDevice device = findDevice(publicId, true);
        requireAdministrator(actorUserId, device);
        JRemoteDeviceAccess grant = findGrantForUpdate(device.id, accessId);
        requireActiveGrant(grant, Instant.now());
        if (grant.userId == device.ownerUserId) {
            throw new JRemoteException(409, "El propietario tiene acceso implícito");
        }
        grant.revokedAt = Instant.now();
        return toEntry(grant);
    }

    private Optional<JRemoteDevicePermission> permissionFor(long userId, JRemoteDevice device) {
        List<JRemoteDevicePermission> permissions = entityManager.createQuery(
                        "SELECT a.permission FROM JRemoteDeviceAccess a " +
                                "WHERE a.deviceId = :deviceId AND a.userId = :userId " +
                                "AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt > :now)",
                        JRemoteDevicePermission.class)
                .setParameter("deviceId", device.id)
                .setParameter("userId", userId)
                .setParameter("now", Instant.now())
                .setMaxResults(1)
                .getResultList();
        return permissions.stream().findFirst();
    }

    private JRemoteDevice findDevice(UUID publicId, boolean lock) {
        if (publicId == null) {
            throw new JRemoteException(400, "Identificador de dispositivo inválido");
        }
        List<Long> deviceIds = entityManager.createQuery(
                        "SELECT d.id FROM JRemoteDevice d WHERE d.publicId = :publicId", Long.class)
                .setParameter("publicId", publicId)
                .setMaxResults(1)
                .getResultList();
        if (deviceIds.isEmpty()) {
            throw new JRemoteException(404, "Dispositivo no encontrado");
        }
        JRemoteDevice device = lock
                ? entityManager.find(JRemoteDevice.class, deviceIds.getFirst(), LockModeType.PESSIMISTIC_WRITE)
                : entityManager.find(JRemoteDevice.class, deviceIds.getFirst());
        if (device == null) {
            throw new JRemoteException(404, "Dispositivo no encontrado");
        }
        return device;
    }

    private Optional<JRemoteDeviceAccess> findActiveGrant(long deviceId, long userId, Instant now) {
        List<JRemoteDeviceAccess> grants = entityManager.createQuery(
                        "SELECT a FROM JRemoteDeviceAccess a " +
                                "WHERE a.deviceId = :deviceId AND a.userId = :userId " +
                                "AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt > :now)",
                        JRemoteDeviceAccess.class)
                .setParameter("deviceId", deviceId)
                .setParameter("userId", userId)
                .setParameter("now", now)
                .setMaxResults(1)
                .getResultList();
        return grants.stream().findFirst();
    }

    private JRemoteDeviceAccess findGrantForUpdate(long deviceId, long accessId) {
        TypedQuery<JRemoteDeviceAccess> query = entityManager.createQuery(
                "SELECT a FROM JRemoteDeviceAccess a WHERE a.id = :accessId AND a.deviceId = :deviceId",
                JRemoteDeviceAccess.class);
        List<JRemoteDeviceAccess> grants = query
                .setParameter("accessId", accessId)
                .setParameter("deviceId", deviceId)
                .setLockMode(LockModeType.PESSIMISTIC_WRITE)
                .setMaxResults(1)
                .getResultList();
        if (grants.isEmpty()) {
            throw new JRemoteException(404, "Permiso no encontrado");
        }
        return grants.getFirst();
    }

    private void requireAdministrator(long actorUserId, JRemoteDevice device) {
        requireAtLeast(actorUserId, device, JRemoteDevicePermission.ADMIN);
    }

    private void requireCanGrantAdmin(long actorUserId, JRemoteDevice device,
                                      JRemoteDevicePermission permission) {
        if (permission == JRemoteDevicePermission.ADMIN && actorUserId != device.ownerUserId) {
            throw new JRemoteException(403, "Solo el propietario puede conceder permisos ADMIN");
        }
    }

    private JRemoteDevicePermission parsePermission(String value) {
        if (value == null || value.isBlank()) {
            throw new JRemoteException(400, "El permiso es requerido");
        }
        try {
            return JRemoteDevicePermission.valueOf(value.trim().toUpperCase(java.util.Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new JRemoteException(400, "Permiso no válido");
        }
    }

    private void validateExpiry(Instant expiresAt, Instant now) {
        if (expiresAt != null && !expiresAt.isAfter(now)) {
            throw new JRemoteException(400, "La expiración debe ser una fecha futura");
        }
    }

    private void requireActiveGrant(JRemoteDeviceAccess grant, Instant now) {
        if (grant.revokedAt != null || (grant.expiresAt != null && !grant.expiresAt.isAfter(now))) {
            throw new JRemoteException(404, "Permiso no encontrado o expirado");
        }
    }

    private static AccessEntry toEntry(JRemoteDeviceAccess grant) {
        return new AccessEntry(grant.id, grant.userId, grant.permission.name(),
                grant.grantedAt, grant.expiresAt, false);
    }
}
