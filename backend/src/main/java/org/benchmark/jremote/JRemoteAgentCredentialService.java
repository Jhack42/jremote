package org.benchmark.jremote;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import jakarta.transaction.Transactional;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;

@ApplicationScoped
public class JRemoteAgentCredentialService {
    private static final int TOKEN_BYTES = 32;

    @Inject
    EntityManager entityManager;

    @ConfigProperty(name = "jremote.device.credential-ttl", defaultValue = "P90D")
    Duration credentialTtl;

    public record IssuedCredential(long id, String token, Instant expiresAt) {
    }

    @Transactional
    public IssuedCredential issue(JRemoteDevice device, String name) {
        if (name != null && name.length() > 150) {
            throw new JRemoteException(400, "El nombre de la credencial no puede superar 150 caracteres");
        }
        if (credentialTtl.isZero() || credentialTtl.isNegative()) {
            throw new IllegalStateException("jremote.device.credential-ttl debe ser positivo");
        }

        String token = generateToken();
        Instant now = Instant.now();
        JRemoteDeviceCredential credential = new JRemoteDeviceCredential();
        credential.deviceId = device.id;
        credential.credentialHash = hashToken(token);
        credential.credentialName = name == null || name.isBlank() ? null : name.trim();
        credential.createdAt = now;
        credential.expiresAt = now.plus(credentialTtl);
        entityManager.persist(credential);
        entityManager.flush();
        return new IssuedCredential(credential.id, token, credential.expiresAt);
    }

    @Transactional
    public JRemoteDevice authenticate(String token) {
        if (!isTokenFormatValid(token)) {
            throw invalidCredential();
        }
        Instant now = Instant.now();
        List<JRemoteDeviceCredential> credentials = entityManager.createQuery(
                        "SELECT c FROM JRemoteDeviceCredential c " +
                                "WHERE c.credentialHash = :hash AND c.revokedAt IS NULL " +
                                "AND (c.expiresAt IS NULL OR c.expiresAt > :now)",
                        JRemoteDeviceCredential.class)
                .setParameter("hash", hashToken(token))
                .setParameter("now", now)
                .setMaxResults(1)
                .getResultList();
        if (credentials.isEmpty()) {
            throw invalidCredential();
        }

        JRemoteDeviceCredential credential = credentials.getFirst();
        JRemoteDevice device = entityManager.find(JRemoteDevice.class, credential.deviceId);
        if (device == null || !device.enabled) {
            throw invalidCredential();
        }
        credential.lastUsedAt = now;
        return device;
    }

    @Transactional
    public void revoke(long deviceId, long credentialId) {
        JRemoteDeviceCredential credential = entityManager.find(JRemoteDeviceCredential.class, credentialId);
        if (credential == null || credential.deviceId != deviceId) {
            throw new JRemoteException(404, "Credencial no encontrada");
        }
        if (credential.revokedAt == null) {
            credential.revokedAt = Instant.now();
        }
    }

    static String generateToken() {
        byte[] bytes = new byte[TOKEN_BYTES];
        new SecureRandom().nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String hashToken(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(token.getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            return HexFormat.of().formatHex(digest).toLowerCase(Locale.ROOT);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by the Java runtime", e);
        }
    }

    private boolean isTokenFormatValid(String token) {
        if (token == null || token.length() != 43) {
            return false;
        }
        try {
            byte[] decoded = Base64.getUrlDecoder().decode(token);
            return decoded.length == TOKEN_BYTES
                    && Base64.getUrlEncoder().withoutPadding().encodeToString(decoded).equals(token);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private JRemoteException invalidCredential() {
        return new JRemoteException(401, "Credencial de agente inválida, revocada o expirada");
    }
}
