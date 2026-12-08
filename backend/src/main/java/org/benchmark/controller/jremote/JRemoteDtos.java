package org.benchmark.controller.jremote;

import org.benchmark.jremote.JRemoteDevice;
import org.benchmark.jremote.JRemoteDeviceService;

import java.time.Instant;
import java.util.UUID;

public final class JRemoteDtos {
    private JRemoteDtos() {
    }

    public record CreateDeviceRequest(
            String deviceName,
            String hostname,
            String operatingSystem,
            String osVersion,
            String architecture,
            String agentVersion,
            String installationId) {
    }

    public record UpdateDeviceRequest(String deviceName, String hostname) {
    }

    public record CreateCredentialRequest(String name) {
    }

    public record HeartbeatRequest(String status) {
    }

    public record ShareDeviceAccessRequest(Long userId, String permission, Instant expiresAt) {
    }

    public record UpdateDeviceAccessRequest(String permission, Instant expiresAt) {
    }

    public record DeviceResponse(
            UUID publicId,
            String deviceName,
            String hostname,
            String operatingSystem,
            String osVersion,
            String architecture,
            String agentVersion,
            String status,
            Instant lastSeenAt,
            boolean enabled,
            Instant createdAt,
            Instant updatedAt,
            String permission) {
        static DeviceResponse from(JRemoteDeviceService.VisibleDevice visible) {
            return from(visible.device(), visible.permission());
        }

        static DeviceResponse from(JRemoteDevice device, String permission) {
            return new DeviceResponse(device.publicId, device.deviceName, device.hostname,
                    device.operatingSystem.name(), device.osVersion, device.architecture, device.agentVersion,
                    device.status.name(), device.lastSeenAt, device.enabled, device.createdAt,
                    device.updatedAt, permission);
        }
    }

    public record CredentialResponse(long id, String token, Instant expiresAt) {
    }

    public record DeviceAccessResponse(
            Long accessId,
            long userId,
            String permission,
            Instant grantedAt,
            Instant expiresAt,
            boolean owner) {
        static DeviceAccessResponse from(
                org.benchmark.jremote.JRemoteDeviceAccessService.AccessEntry entry) {
            return new DeviceAccessResponse(entry.id(), entry.userId(), entry.permission(),
                    entry.grantedAt(), entry.expiresAt(), entry.owner());
        }
    }

    public record FavoriteResponse(DeviceResponse device, Instant favoritedAt) {
        static FavoriteResponse from(org.benchmark.jremote.JRemoteFavoriteService.FavoriteEntry entry) {
            return new FavoriteResponse(
                    DeviceResponse.from(entry.device(), entry.permission()), entry.favoritedAt());
        }
    }

    public record FavoriteMutationResponse(boolean success, boolean alreadyFavorited) {
    }

    public record DeviceRegistrationResponse(
            boolean success,
            DeviceResponse device,
            CredentialResponse credential,
            boolean alreadyRegistered) {
    }

    public record AgentHeartbeatResponse(
            boolean success,
            UUID devicePublicId,
            String status,
            Instant lastSeenAt) {
    }

    public record PendingRemoteSessionResponse(String publicId) {
    }

    public record CreateRemoteSessionRequest(String deviceId) {
    }

    public record RemoteSessionResponse(
            String id,
            String deviceId,
            String deviceName,
            String operatingSystem,
            String status,
            Instant startedAt,
            String permission) {
    }

    public record ConnectionResponse(
            String id,
            String sourceDeviceName,
            String destinationDeviceId,
            String destinationDeviceName,
            Instant startedAt,
            Long durationSeconds,
            String status) {
    }

    public record ErrorResponse(boolean success, String message) {
    }
}
