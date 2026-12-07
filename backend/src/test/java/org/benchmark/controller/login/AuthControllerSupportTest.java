package org.benchmark.controller.login;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;

class AuthControllerSupportTest {
    private static final String ALLOWED_ORIGINS =
            "https://youtube.jakdev.com,http://localhost:3000,https://admin.example.com";

    @Test
    void selectsRequestOriginWhenItIsAllowed() {
        assertEquals("http://localhost:3000",
                AuthControllerSupport.selectFrontendOrigin("http://localhost:3000", null, ALLOWED_ORIGINS));
        assertEquals("https://admin.example.com",
                AuthControllerSupport.selectFrontendOrigin("https://admin.example.com", null, ALLOWED_ORIGINS));
    }

    @Test
    void extractsAllowedOriginFromRefererWhenOriginIsMissing() {
        assertEquals("https://admin.example.com",
                AuthControllerSupport.selectFrontendOrigin(null,
                        "https://admin.example.com/login?next=%2Fforgot-password", ALLOWED_ORIGINS));
    }

    @Test
    void rejectsUntrustedOriginAndUsesConfiguredFallback() {
        assertEquals("https://youtube.jakdev.com",
                AuthControllerSupport.selectFrontendOrigin("https://attacker.example", null, ALLOWED_ORIGINS));
    }
}
