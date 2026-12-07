package org.benchmark.jremote;

import org.junit.jupiter.api.Test;

import java.util.Base64;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JRemoteAgentCredentialServiceTest {
    @Test
    void generatesIndependent256BitTokensAndSha256HexDigests() {
        String first = JRemoteAgentCredentialService.generateToken();
        String second = JRemoteAgentCredentialService.generateToken();

        assertEquals(32, Base64.getUrlDecoder().decode(first).length);
        assertEquals(32, Base64.getUrlDecoder().decode(second).length);
        assertNotEquals(first, second);

        String digest = JRemoteAgentCredentialService.hashToken(first);
        assertTrue(digest.matches("[0-9a-f]{64}"));
        assertEquals(digest, JRemoteAgentCredentialService.hashToken(first));
        assertNotEquals(first, digest);
    }
}
