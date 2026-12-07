package org.benchmark;

import io.quarkus.test.junit.QuarkusTest;
import org.junit.jupiter.api.Test;

import static io.restassured.RestAssured.given;
import static org.hamcrest.CoreMatchers.containsString;
import static org.hamcrest.Matchers.hasItems;
import static org.hamcrest.CoreMatchers.is;

@QuarkusTest
class GreetingResourceTest {
    @Test
    void testHelloEndpoint() {
        given()
          .when().get("/hello")
          .then()
             .statusCode(200)
             .body(is("Hello from Quarkus REST"));
    }

    @Test
    void testLocalConnectionDashboard() {
        given()
          .when().get("/")
          .then()
             .statusCode(200)
             .header("Content-Type", containsString("text/html"))
             .body(containsString("Quarkus — Estado de conexiones"))
             .body(containsString("/api/health/connections"));
    }

    @Test
    void testConnectionDiagnosticsEndpoint() {
        given()
          .when().get("/api/health/connections")
          .then()
             .statusCode(200)
             .body("checks[0].status", is("connected"))
             .body("checks.name", hasItems(
                     "PostgreSQL", "SMTP", "Google OAuth", "MinIO",
                     "Microservicio Python", "Procesamiento de video"));
    }

    @Test
    void testLoginRejectsMissingCredentials() {
        given()
          .contentType("application/json")
          .body("{\"email\":\"\",\"password\":\"\"}")
          .when().post("/api/auth/login")
          .then()
             .statusCode(400)
             .body(containsString("Email requerido"));
    }

    @Test
    void testUnauthenticatedCheckAndCors() {
        given()
          .when().get("/api/auth/check")
          .then()
             .statusCode(200)
             .body("authenticated", is(false));

        given()
          .header("Origin", "http://localhost:3000")
          .header("Access-Control-Request-Method", "POST")
          .when().options("/api/auth/login")
          .then()
             .statusCode(200)
             .header("Access-Control-Allow-Origin", is("http://localhost:3000"))
             .header("Access-Control-Allow-Credentials", is("true"));

        given()
          .header("Origin", "https://youtube.jakdev.com")
          .header("Access-Control-Request-Method", "POST")
          .header("Access-Control-Request-Headers", "content-type,x-device-fingerprint")
          .when().options("/api/auth/login")
          .then()
             .statusCode(200)
             .header("Access-Control-Allow-Origin", is("https://youtube.jakdev.com"))
             .header("Access-Control-Allow-Credentials", is("true"))
             .header("Access-Control-Allow-Methods", containsString("POST"))
             .header("Access-Control-Allow-Headers", containsString("x-device-fingerprint"));
    }

    @Test
    void testJRemoteDevicesRejectsUnauthenticatedRequests() {
        given()
          .when().get("/api/jremote/devices")
          .then()
             .statusCode(401);
    }

}