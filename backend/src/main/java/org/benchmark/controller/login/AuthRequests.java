package org.benchmark.controller.login;

import java.util.Map;

public final class AuthRequests {
    private AuthRequests() {
    }

    public record LoginRequest(String email, String password, Boolean remember,
                               String deviceFingerprint, Map<String, Object> deviceInfo, String appSlug) {
    }

    public record RegisterRequest(String username, String email, String password, Boolean terms) {
    }

    public record PasswordResetRequest(String token, String password, String confirmPassword) {
    }

    public record SetPasswordRequest(String password, String confirmPassword) {
    }

    public record GoogleMobileRequest(String id_token, String device_name) {
    }
}
