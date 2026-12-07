package org.benchmark.config;

import io.quarkus.runtime.StartupEvent;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.enterprise.event.Observes;
import org.eclipse.microprofile.config.inject.ConfigProperty;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

@ApplicationScoped
public class RequiredConfigurationValidator {
    @ConfigProperty(name = "quarkus.datasource.jdbc.url")
    String databaseUrl;

    @ConfigProperty(name = "quarkus.datasource.username")
    String databaseUsername;

    @ConfigProperty(name = "quarkus.datasource.password")
    String databasePassword;

    @ConfigProperty(name = "quarkus.mailer.from")
    String mailFrom;

    @ConfigProperty(name = "quarkus.mailer.host")
    String mailHost;

    @ConfigProperty(name = "quarkus.mailer.port")
    String mailPort;

    @ConfigProperty(name = "quarkus.mailer.username")
    String mailUsername;

    @ConfigProperty(name = "quarkus.mailer.password")
    String mailPassword;

    @ConfigProperty(name = "quarkus.mailer.mock")
    boolean mailerMock;

    void validateRequiredConfiguration(@Observes StartupEvent event) {
        List<String> missing = missingConfiguration(Map.of(
                "DATABASE_URL", databaseUrl,
                "DATABASE_USERNAME", databaseUsername,
                "DATABASE_PASSWORD", databasePassword,
                "MAIL_FROM", mailFrom,
                "MAIL_HOST", mailHost,
                "MAIL_PORT", mailPort,
                "MAIL_USERNAME", mailUsername,
                "MAIL_PASSWORD", mailPassword), mailerMock);
        if (!missing.isEmpty()) {
            throw new IllegalStateException(
                    "Required configuration is missing or blank: " + String.join(", ", missing));
        }
    }

    static List<String> missingConfiguration(Map<String, String> values, boolean mailerMock) {
        List<String> required = new ArrayList<>(List.of(
                "DATABASE_URL", "DATABASE_USERNAME", "DATABASE_PASSWORD",
                "MAIL_FROM", "MAIL_HOST", "MAIL_PORT"));
        if (!mailerMock) {
            required.add("MAIL_USERNAME");
            required.add("MAIL_PASSWORD");
        }
        return required.stream()
                .filter(name -> values.get(name) == null || values.get(name).isBlank())
                .toList();
    }
}
