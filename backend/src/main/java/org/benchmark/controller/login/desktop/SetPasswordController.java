package org.benchmark.controller.login.desktop;

import jakarta.inject.Inject;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.UserAccount;
import org.benchmark.controller.login.AuthControllerSupport;
import org.benchmark.controller.login.AuthRequests.SetPasswordRequest;

import java.util.Map;
import java.util.Optional;

@Path("/api/desktop/auth")
public class SetPasswordController {
    @Inject
    AuthService auth;

    @Inject
    AuthControllerSupport support;

    @POST
    @Path("/set-password")
    public Response setPassword(SetPasswordRequest request, @Context HttpHeaders headers) {
        Optional<UserAccount> current = auth.currentUser(support.tokenFrom(headers));
        if (current.isEmpty()) {
            return support.error(401, "Debes estar autenticado para establecer una contraseña");
        }
        if (request == null) {
            return support.error(400, "Datos inválidos");
        }
        try {
            auth.setPassword(current.get().id, request.password(), request.confirmPassword());
            return Response.ok(Map.of("success", true, "message",
                    "Contraseña establecida exitosamente. Ahora puedes iniciar sesión con correo/contraseña o con tus proveedores vinculados"))
                    .build();
        } catch (AuthService.AuthException e) {
            return support.error(e.status(), e.getMessage());
        }
    }
}
