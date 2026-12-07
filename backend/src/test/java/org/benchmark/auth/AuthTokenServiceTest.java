package org.benchmark.auth;

import io.quarkus.test.junit.QuarkusTest;
import jakarta.inject.Inject;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.time.Instant;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

@QuarkusTest
class AuthTokenServiceTest {
    @TempDir
    Path tempDir;

    @Inject
    AuthTokenService tokenService;

    @Test
    void developmentSecretIsStoredWithPrivatePermissionsAndSurvivesReload() throws IOException {
        Path secretFile = tempDir.resolve("auth-jwt.secret");

        String first = AuthTokenService.loadOrCreateDevelopmentSecret(secretFile);
        String afterRestart = AuthTokenService.loadOrCreateDevelopmentSecret(secretFile);

        assertEquals(first, afterRestart);
        assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(secretFile)));
    }

    @Test
    void verifiesSignedTokenAndRejectsTampering() {
        String token = tokenService.sign(Map.of(
                "iss", tokenService.issuer(),
                "typ", "test",
                "exp", Instant.now().plusSeconds(30).getEpochSecond()
        ));

        assertEquals("test", tokenService.verify(token).orElseThrow().get("typ"));

        int payloadStart = token.indexOf('.') + 1;
        char replacement = token.charAt(payloadStart) == 'a' ? 'b' : 'a';
        String tampered = token.substring(0, payloadStart) + replacement + token.substring(payloadStart + 1);
        assertTrue(tokenService.verify(tampered).isEmpty());
    }
}
