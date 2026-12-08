package org.benchmark.controller.login.desktop;

import jakarta.inject.Inject;
import io.smallrye.common.annotation.Blocking;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Response;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.UserAccount;
import org.benchmark.controller.login.AuthControllerSupport;
import org.benchmark.controller.login.AuthRequests.RegisterRequest;

import java.util.LinkedHashMap;
import java.util.Map;

@Path("/api/desktop/auth")
public class RegisterController {
    @Inject
    AuthService auth;

    @Inject
    AuthControllerSupport support;

    @POST
    @Path("/register")
    @Blocking
    public Response register(RegisterRequest request) {
        if (request == null) {
            return support.error(400, "Datos de registro inválidos");
        }
        AuthService.RegistrationResult result = auth.register(
                request.username(), request.email(), request.password(), Boolean.TRUE.equals(request.terms()));
        if (!result.created() && !result.errors().isEmpty()) {
            boolean conflict = result.message().equals("El correo electrónico ya está registrado")
                    || result.message().equals("El nombre de usuario ya está en uso");
            return Response.status(conflict ? 409 : 400)
                    .entity(Map.of("success", false, "message", result.message(), "errors", result.errors()))
                    .build();
        }
        if (result.created() || result.verificationToken() != null) {
            UserAccount user = auth.userByEmail(request.email());
            boolean emailSent = support.sendVerification(user.email, user.username, result.verificationToken());
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("success", true);
            body.put("message", result.message());
            body.put("emailSent", emailSent);
            if (support.exposeDevelopmentTokens() && !emailSent) {
                body.put("devToken", result.verificationToken());
            }
            return Response.status(result.created() ? 201 : 200).entity(body).build();
        }
        return Response.status(400).entity(Map.of(
                "success", false,
                "message", result.message(),
                "errors", result.errors()
        )).build();
    }

    @GET
    @Path("/verify-email")
    public Response verifyEmail(@QueryParam("token") String token) {
        if (!auth.verifyEmail(token)) {
            return support.error(400, "Token de verificación inválido o expirado");
        }
        return Response.ok(Map.of("success", true,
                "message", "Email verificado exitosamente. Ya puedes iniciar sesión.")).build();
    }
}
