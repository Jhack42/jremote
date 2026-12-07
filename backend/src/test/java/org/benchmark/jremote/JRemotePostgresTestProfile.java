package org.benchmark.jremote;

import io.quarkus.test.junit.QuarkusTestProfile;

import java.util.Map;

public class JRemotePostgresTestProfile implements QuarkusTestProfile {
    @Override
    public Map<String, String> getConfigOverrides() {
        return Map.of(
                "quarkus.datasource.db-kind", "postgresql",
                "quarkus.datasource.devservices.enabled", "false",
                "quarkus.hibernate-orm.schema-management.strategy", "none",
                "quarkus.flyway.migrate-at-start", "false");
    }
}
