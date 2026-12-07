package org.benchmark.auth;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.annotation.PostConstruct;
import io.quarkus.runtime.LaunchMode;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.channels.SeekableByteChannel;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.EnumSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

@ApplicationScoped
public class AuthTokenService {
    private static final String HMAC_ALGORITHM = "HmacSHA256";
    private static final Base64.Encoder ENCODER = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder DECODER = Base64.getUrlDecoder();

    @Inject
    ObjectMapper objectMapper;

    @ConfigProperty(name = "auth.jwt.secret", defaultValue = "not-configured")
    String configuredSecret;

    private String secret;

    @ConfigProperty(name = "auth.jwt.issuer")
    String issuer;

    @PostConstruct
    void initializeSecret() {
        if (configuredSecret == null || configuredSecret.isBlank() || "not-configured".equals(configuredSecret)) {
            if (LaunchMode.current() != LaunchMode.DEVELOPMENT) {
                throw new IllegalStateException("AUTH_JWT_SECRET must be set outside Quarkus dev mode");
            }
            Path secretFile = Path.of(System.getProperty("user.home"), ".config",
                    "quarkus-java-native", "auth-jwt.secret");
            try {
                secret = loadOrCreateDevelopmentSecret(secretFile);
            } catch (IOException e) {
                throw new IllegalStateException("Unable to load persistent dev JWT secret from "
                        + secretFile + "; fix its permissions or configure AUTH_JWT_SECRET", e);
            }
            return;
        }
        if (configuredSecret.getBytes(StandardCharsets.UTF_8).length < 32) {
            throw new IllegalStateException("AUTH_JWT_SECRET must contain at least 32 UTF-8 bytes");
        }
        secret = configuredSecret;
    }

    static String loadOrCreateDevelopmentSecret(Path secretFile) throws IOException {
        Path parent = secretFile.getParent();
        if (parent == null) {
            throw new IOException("Development JWT secret path must have a parent directory");
        }
        Files.createDirectories(parent);

        try {
            byte[] generated = new byte[48];
            new SecureRandom().nextBytes(generated);
            String value = Base64.getUrlEncoder().withoutPadding().encodeToString(generated);
            Set<java.nio.file.attribute.PosixFilePermission> permissions =
                    PosixFilePermissions.fromString("rw-------");
            try (SeekableByteChannel channel = Files.newByteChannel(secretFile,
                    EnumSet.of(StandardOpenOption.CREATE_NEW, StandardOpenOption.WRITE),
                    PosixFilePermissions.asFileAttribute(permissions))) {
                channel.write(ByteBuffer.wrap(value.getBytes(StandardCharsets.UTF_8)));
            }
            return value;
        } catch (FileAlreadyExistsException e) {
            if (!Files.isRegularFile(secretFile, LinkOption.NOFOLLOW_LINKS)) {
                throw new IOException("Development JWT secret must be a regular file, not a symlink", e);
            }
            Set<java.nio.file.attribute.PosixFilePermission> permissions =
                    Files.getPosixFilePermissions(secretFile, LinkOption.NOFOLLOW_LINKS);
            if (!PosixFilePermissions.toString(permissions).equals("rw-------")) {
                throw new IOException("Development JWT secret permissions must be 600");
            }
            String value = Files.readString(secretFile, StandardCharsets.UTF_8).trim();
            if (value.getBytes(StandardCharsets.UTF_8).length < 32) {
                throw new IOException("Development JWT secret file must contain at least 32 UTF-8 bytes");
            }
            return value;
        }
    }

    public String issuer() {
        return issuer;
    }

    public String sign(Map<String, Object> claims) {
        byte[] key = secret.getBytes(StandardCharsets.UTF_8);
        try {
            String header = ENCODER.encodeToString(objectMapper.writeValueAsBytes(Map.of("alg", "HS256", "typ", "JWT")));
            String payload = ENCODER.encodeToString(objectMapper.writeValueAsBytes(claims));
            String unsigned = header + "." + payload;
            return unsigned + "." + ENCODER.encodeToString(mac(key, unsigned.getBytes(StandardCharsets.US_ASCII)));
        } catch (Exception e) {
            throw new IllegalStateException("Unable to create authentication token", e);
        }
    }

    public Optional<Map<String, Object>> verify(String token) {
        if (token == null) {
            return Optional.empty();
        }
        byte[] key = secret.getBytes(StandardCharsets.UTF_8);
        try {
            String[] parts = token.split("\\.", -1);
            if (parts.length != 3) {
                return Optional.empty();
            }
            byte[] expected = mac(key, (parts[0] + "." + parts[1]).getBytes(StandardCharsets.US_ASCII));
            if (!MessageDigest.isEqual(expected, DECODER.decode(parts[2]))) {
                return Optional.empty();
            }
            Map<String, Object> header = objectMapper.readValue(DECODER.decode(parts[0]), new TypeReference<Map<String, Object>>() {});
            if (!"HS256".equals(header.get("alg")) || !"JWT".equals(header.get("typ"))) {
                return Optional.empty();
            }
            Map<String, Object> claims = objectMapper.readValue(DECODER.decode(parts[1]), new TypeReference<Map<String, Object>>() {});
            if (!issuer.equals(claims.get("iss"))) {
                return Optional.empty();
            }
            Object expiry = claims.get("exp");
            if (!(expiry instanceof Number number) || number.longValue() <= Instant.now().getEpochSecond()) {
                return Optional.empty();
            }
            return Optional.of(claims);
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    private byte[] mac(byte[] key, byte[] input) throws Exception {
        Mac mac = Mac.getInstance(HMAC_ALGORITHM);
        mac.init(new SecretKeySpec(key, HMAC_ALGORITHM));
        return mac.doFinal(input);
    }
}
