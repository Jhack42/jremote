package org.benchmark.jremote;

import io.quarkus.test.TestTransaction;
import io.quarkus.test.common.QuarkusTestResource;
import io.quarkus.test.junit.QuarkusTest;
import io.quarkus.test.junit.TestProfile;
import jakarta.inject.Inject;
import jakarta.persistence.EntityManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

import static io.restassured.RestAssured.given;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.assertThrows;

@QuarkusTest
@TestProfile(JRemotePostgresTestProfile.class)
@QuarkusTestResource(value = JRemotePostgresTestResource.class, restrictToAnnotatedClass = true)
class JRemoteRemoteSessionTest {
    private static final UUID DEVICE_PUBLIC_ID = UUID.fromString("4f450aac-35be-4d80-92d4-0ddc407c671a");

    @Inject
    JRemoteConnectionSessionService sessions;

    @Inject
    JRemoteDeviceAccessService accessService;

    @Inject
    JRemoteTestDatabase testDatabase;

    @Inject
    EntityManager entityManager;

    @BeforeEach
    void resetDatabase() {
        testDatabase.reset();
        entityManager.clear();
    }

    @Test
    @TestTransaction
    void ownerCanStartAndEndOneSessionWhileAgentCanDiscoverIt() {
        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'ONLINE' WHERE id = 1").executeUpdate();

        var created = sessions.create(1, DEVICE_PUBLIC_ID);
        assertEquals("connecting", created.status());
        assertEquals("LINUX", created.operatingSystem());
        assertEquals("OWNER", created.permission());
        assertEquals(1, sessions.pendingForAgent(entityManager.find(JRemoteDevice.class, 1L)).size());
        assertEquals(409, assertThrows(JRemoteException.class,
                () -> sessions.create(1, DEVICE_PUBLIC_ID)).status());

        UUID publicId = UUID.fromString(created.id());
        sessions.markSignaling(1, publicId);
        sessions.end(1, publicId);
        assertEquals("disconnected", sessions.get(1, publicId).status());
        assertEquals(0, sessions.pendingForAgent(entityManager.find(JRemoteDevice.class, 1L)).size());
    }

    @Test
    @TestTransaction
    void endAllTerminatesOnlySessionsRequestedByThatUser() {
        UUID secondDevicePublicId = UUID.fromString("65e0c250-6958-4a2e-90f1-e9f0e867f1bc");
        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'ONLINE' WHERE id = 1").executeUpdate();
        entityManager.createNativeQuery("""
                INSERT INTO public.jremote_devices
                    (id, public_id, owner_user_id, device_name, operating_system, status, is_enabled, metadata)
                VALUES (2, :publicId, 1, 'Second test device', 'LINUX', 'ONLINE', TRUE, '{}'::jsonb)
                """)
                .setParameter("publicId", secondDevicePublicId)
                .executeUpdate();
        entityManager.createNativeQuery(
                "ALTER TABLE public.jremote_devices ALTER COLUMN id RESTART WITH 3").executeUpdate();
        accessService.share(1, secondDevicePublicId, 3, "CONTROL", null);

        var ownedSession = sessions.create(1, DEVICE_PUBLIC_ID);
        UUID ownedSessionId = UUID.fromString(ownedSession.id());
        sessions.markConnectedForSession(ownedSessionId);
        var otherUserSession = sessions.create(3, secondDevicePublicId);
        UUID otherUserSessionId = UUID.fromString(otherUserSession.id());

        assertEquals(java.util.List.of(ownedSessionId), sessions.endAll(1));
        assertEquals("disconnected", sessions.get(1, ownedSessionId).status());
        assertEquals("connecting", sessions.get(3, otherUserSessionId).status());
    }

    @Test
    @TestTransaction
    void controlGrantIsPassedToAgentAndDowngradeTerminatesItsActiveSession() {
        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'ONLINE' WHERE id = 1").executeUpdate();
        Instant expiry = Instant.now().plus(1, ChronoUnit.DAYS);
        var grant = accessService.share(1, DEVICE_PUBLIC_ID, 3, "CONTROL", expiry);
        var created = sessions.create(3, DEVICE_PUBLIC_ID);
        UUID publicId = UUID.fromString(created.id());

        var controlAccess = sessions.authorizeAgent(1, publicId);
        assertTrue(controlAccess.allowed());
        assertEquals("CONTROL", created.permission());
        assertTrue(controlAccess.expiresAt().isAfter(Instant.now()));

        accessService.updateAccess(1, DEVICE_PUBLIC_ID, grant.id(), "VIEW", expiry);
        assertEquals(java.util.List.of(publicId),
                sessions.terminateForAccessChange(DEVICE_PUBLIC_ID, 3));
        assertEquals("disconnected", sessions.get(3, publicId).status());
    }

    @Test
    @TestTransaction
    void viewGrantDoesNotAuthorizeAgentInput() {
        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'ONLINE' WHERE id = 1").executeUpdate();
        accessService.share(1, DEVICE_PUBLIC_ID, 3, "VIEW", null);
        var created = sessions.create(3, DEVICE_PUBLIC_ID);

        assertEquals("VIEW", created.permission());
        assertFalse(sessions.authorizeAgent(1, UUID.fromString(created.id())).allowed());
    }

    @Test
    @TestTransaction
    void viewerDisconnectKeepsSessionAvailableForPageRefresh() {
        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'ONLINE' WHERE id = 1").executeUpdate();
        var created = sessions.create(1, DEVICE_PUBLIC_ID);
        UUID publicId = UUID.fromString(created.id());
        var device = entityManager.find(JRemoteDevice.class, 1L);

        sessions.markSignaling(1, publicId);
        sessions.connectionClosed(publicId, "viewer");
        assertEquals("connecting", sessions.get(1, publicId).status());
        assertEquals(1, sessions.pendingForAgent(device).size());

        sessions.markSignaling(1, publicId);
        sessions.markConnectedForSession(publicId);
        sessions.connectionClosed(publicId, "viewer");
        assertEquals("connecting", sessions.get(1, publicId).status());
        assertEquals(1, sessions.pendingForAgent(device).size());
    }

    @Test
    @TestTransaction
    void sessionCreationRequiresDevicePermissionAndOnlineAgent() {
        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'ONLINE' WHERE id = 1").executeUpdate();
        assertEquals(403, assertThrows(JRemoteException.class,
                () -> sessions.create(4, DEVICE_PUBLIC_ID)).status());

        entityManager.createNativeQuery(
                "UPDATE public.jremote_devices SET status = 'OFFLINE' WHERE id = 1").executeUpdate();
        entityManager.clear();
        assertEquals(409, assertThrows(JRemoteException.class,
                () -> sessions.create(1, DEVICE_PUBLIC_ID)).status());
    }

    @Test
    void sessionEndpointsRequireAnAuthenticatedUser() {
        given()
                .when().get("/api/jremote/sessions/recent")
                .then().statusCode(401);

        given()
                .contentType("application/json")
                .body("{\"deviceId\":\"" + DEVICE_PUBLIC_ID + "\"}")
                .when().post("/api/jremote/sessions")
                .then().statusCode(401);

        given()
                .when().post("/api/jremote/sessions/end-all")
                .then().statusCode(401);
    }
}
