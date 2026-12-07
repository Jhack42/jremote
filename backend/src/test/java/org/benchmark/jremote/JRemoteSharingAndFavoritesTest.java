package org.benchmark.jremote;

import io.quarkus.test.junit.QuarkusTest;
import io.quarkus.test.common.QuarkusTestResource;
import io.quarkus.test.junit.TestProfile;
import io.quarkus.test.TestTransaction;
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
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

@QuarkusTest
@TestProfile(JRemotePostgresTestProfile.class)
@QuarkusTestResource(value = JRemotePostgresTestResource.class, restrictToAnnotatedClass = true)
class JRemoteSharingAndFavoritesTest {
    private static final UUID DEVICE_PUBLIC_ID = UUID.fromString("4f450aac-35be-4d80-92d4-0ddc407c671a");

    @Inject
    JRemoteDeviceAccessService accessService;

    @Inject
    JRemoteFavoriteService favoriteService;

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
    void ownerCanShareAndQueryPermissionsWithoutExposingUserDetails() {
        var grant = accessService.share(1, DEVICE_PUBLIC_ID, 3, "VIEW", null);

        assertEquals(3L, grant.userId());
        assertEquals("VIEW", grant.permission());
        assertEquals(1L, entityManager.createNativeQuery(
                        "SELECT granted_by FROM public.jremote_device_access WHERE id = :id")
                .setParameter("id", grant.id())
                .getSingleResult());

        var listed = accessService.listAccess(1, DEVICE_PUBLIC_ID);
        assertEquals(2, listed.size());
        assertTrue(listed.getFirst().owner());
        assertEquals(3L, accessService.getUserAccess(1, DEVICE_PUBLIC_ID, 3).userId());
    }

    @Test
    @TestTransaction
    void updatesAndRevokesOnlyTheMatchingActiveGrant() {
        var grant = accessService.share(1, DEVICE_PUBLIC_ID, 3, "VIEW", null);
        Instant expiry = Instant.now().plus(1, ChronoUnit.DAYS);

        var updated = accessService.updateAccess(1, DEVICE_PUBLIC_ID, grant.id(), "CONTROL", expiry);
        assertEquals("CONTROL", updated.permission());
        assertEquals(expiry, updated.expiresAt());

        accessService.revokeAccess(1, DEVICE_PUBLIC_ID, grant.id());
        assertTrue(isJRemoteError(404, () -> accessService.getUserAccess(1, DEVICE_PUBLIC_ID, 3)));
        assertEquals(1, accessService.listAccess(1, DEVICE_PUBLIC_ID).size());
    }

    @Test
    @TestTransaction
    void regrantArchivesAnExpiredRowAndRejectsDuplicateActiveGrants() {
        entityManager.createNativeQuery("""
                INSERT INTO public.jremote_device_access
                    (device_id, user_id, granted_by, permission, granted_at, expires_at)
                VALUES (1, 3, 1, 'VIEW', CURRENT_TIMESTAMP - INTERVAL '2 hours',
                        CURRENT_TIMESTAMP - INTERVAL '1 hour')
                """).executeUpdate();

        assertEquals(1, accessService.listAccess(1, DEVICE_PUBLIC_ID).size());
        assertTrue(isJRemoteError(403, () -> accessService.requireAtLeast(
                3, entityManager.find(JRemoteDevice.class, 1L), JRemoteDevicePermission.VIEW)));
        var regranted = accessService.share(1, DEVICE_PUBLIC_ID, 3, "CONTROL", null);

        assertEquals(1L, entityManager.createNativeQuery(
                        "SELECT count(*) FROM public.jremote_device_access " +
                                "WHERE device_id = 1 AND user_id = 3 AND revoked_at IS NOT NULL")
                .getSingleResult());
        assertEquals(1L, entityManager.createNativeQuery(
                        "SELECT count(*) FROM public.jremote_device_access " +
                                "WHERE device_id = 1 AND user_id = 3 AND revoked_at IS NULL")
                .getSingleResult());
        assertEquals("CONTROL", regranted.permission());
        assertThrows(JRemoteException.class,
                () -> accessService.share(1, DEVICE_PUBLIC_ID, 3, "VIEW", null));
    }

    @Test
    @TestTransaction
    void onlyOwnersOrAdminsCanManageAccessAndOnlyOwnersCanGrantAdmin() {
        assertTrue(isJRemoteError(403,
                () -> accessService.share(4, DEVICE_PUBLIC_ID, 3, "VIEW", null)));

        var adminGrant = accessService.share(1, DEVICE_PUBLIC_ID, 2, "ADMIN", null);
        assertEquals("ADMIN", adminGrant.permission());
        assertTrue(isJRemoteError(403,
                () -> accessService.share(2, DEVICE_PUBLIC_ID, 3, "ADMIN", null)));

        var controlGrant = accessService.share(2, DEVICE_PUBLIC_ID, 3, "CONTROL", null);
        assertEquals("CONTROL", controlGrant.permission());
        assertTrue(isJRemoteError(403,
                () -> accessService.listAccess(4, DEVICE_PUBLIC_ID)));
    }

    @Test
    @TestTransaction
    void favoritesRequireAccessAreIdempotentAndDisappearAfterAccessRevocation() {
        assertTrue(isJRemoteError(403, () -> favoriteService.add(4, DEVICE_PUBLIC_ID)));

        var grant = accessService.share(1, DEVICE_PUBLIC_ID, 3, "VIEW", null);
        assertTrue(favoriteService.add(3, DEVICE_PUBLIC_ID));
        assertFalse(favoriteService.add(3, DEVICE_PUBLIC_ID));
        assertEquals(1, favoriteService.list(3).size());

        accessService.revokeAccess(1, DEVICE_PUBLIC_ID, grant.id());
        assertTrue(favoriteService.list(3).isEmpty());

        favoriteService.remove(3, DEVICE_PUBLIC_ID);
        assertEquals(0L, entityManager.createNativeQuery(
                        "SELECT count(*) FROM public.jremote_favorites WHERE user_id = 3")
                .getSingleResult());
    }

    @Test
    void jremoteEndpointsUseTheExistingAuthenticatedIdentity() {
        given()
                .when().get("/api/jremote/favorites")
                .then().statusCode(401);

        given()
                .contentType("application/json")
                .body("{\"userId\":3,\"permission\":\"VIEW\"}")
                .when().post("/api/jremote/devices/" + DEVICE_PUBLIC_ID + "/access")
                .then().statusCode(401);
    }

    private boolean isJRemoteError(int status, Runnable action) {
        JRemoteException exception = assertThrows(JRemoteException.class, action::run);
        return exception.status() == status;
    }
}
