package org.benchmark.jremote;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.transaction.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@ApplicationScoped
public class JRemoteFavoriteService {
    @Inject
    EntityManager entityManager;

    @Inject
    JRemoteDeviceAccessService accessService;

    public record FavoriteEntry(JRemoteDevice device, String permission, Instant favoritedAt) {
    }

    @Transactional
    public boolean add(long userId, UUID publicId) {
        JRemoteDevice device = findDevice(publicId);
        accessService.requireAtLeast(userId, device, JRemoteDevicePermission.VIEW);
        int inserted = entityManager.createNativeQuery(
                        "INSERT INTO public.jremote_favorites (user_id, device_id) " +
                                "VALUES (:userId, :deviceId) ON CONFLICT (user_id, device_id) DO NOTHING")
                .setParameter("userId", userId)
                .setParameter("deviceId", device.id)
                .executeUpdate();
        return inserted == 1;
    }

    @Transactional
    public List<FavoriteEntry> list(long userId) {
        Instant now = Instant.now();
        List<JRemoteFavorite> favorites = entityManager.createQuery(
                        "SELECT f FROM JRemoteFavorite f " +
                                "WHERE f.userId = :userId AND EXISTS (" +
                                "SELECT d.id FROM JRemoteDevice d WHERE d.id = f.deviceId AND (" +
                                "d.ownerUserId = :userId OR EXISTS (" +
                                "SELECT a.id FROM JRemoteDeviceAccess a " +
                                "WHERE a.deviceId = d.id AND a.userId = :userId " +
                                "AND a.revokedAt IS NULL AND (a.expiresAt IS NULL OR a.expiresAt > :now)))) " +
                                "ORDER BY f.createdAt DESC",
                        JRemoteFavorite.class)
                .setParameter("userId", userId)
                .setParameter("now", now)
                .getResultList();

        return favorites.stream()
                .map(favorite -> {
                    JRemoteDevice device = entityManager.find(JRemoteDevice.class, favorite.deviceId);
                    return new FavoriteEntry(device, accessService.accessLabel(userId, device), favorite.createdAt);
                })
                .toList();
    }

    @Transactional
    public void remove(long userId, UUID publicId) {
        JRemoteDevice device = findDevice(publicId);
        entityManager.createQuery(
                        "DELETE FROM JRemoteFavorite f WHERE f.userId = :userId AND f.deviceId = :deviceId")
                .setParameter("userId", userId)
                .setParameter("deviceId", device.id)
                .executeUpdate();
    }

    private JRemoteDevice findDevice(UUID publicId) {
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
}
