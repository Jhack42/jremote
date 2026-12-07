package org.benchmark.config;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;

class RequiredConfigurationValidatorTest {
    @Test
    void requiresDatabaseAndSmtpSettingsOutsideMockMode() {
        assertEquals(List.of(
                "DATABASE_URL", "DATABASE_USERNAME", "DATABASE_PASSWORD",
                "MAIL_FROM", "MAIL_HOST", "MAIL_PORT", "MAIL_USERNAME", "MAIL_PASSWORD"),
                RequiredConfigurationValidator.missingConfiguration(Map.of(), false));
    }

    @Test
    void allowsMockMailerToOmitSmtpCredentials() {
        assertEquals(List.of(
                "DATABASE_URL", "DATABASE_USERNAME", "DATABASE_PASSWORD",
                "MAIL_FROM", "MAIL_HOST", "MAIL_PORT"),
                RequiredConfigurationValidator.missingConfiguration(Map.of(), true));
    }
}
