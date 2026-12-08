package org.benchmark.controller.login.desktop;

import jakarta.inject.Inject;
import io.smallrye.common.annotation.Blocking;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.QueryParam;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.EmailService;
import org.benchmark.auth.UserAccount;
import org.benchmark.controller.login.AuthControllerSupport;
import org.benchmark.controller.login.AuthRequests.PasswordResetRequest;

import java.util.LinkedHashMap;
import java.util.Map;

@Path("/api/desktop/auth")
public class PasswordResetController {
    @Inject
    AuthService auth;

    @Inject
    EmailService emailService;

    @Inject
    AuthControllerSupport support;

    @POST
    @Path("/forgot-password")
    @Blocking
    public Response forgotPassword(Map<String, String> request, @Context HttpHeaders headers) {
        String email = request == null ? null : request.get("email");
        AuthService.ResetRequestResult result = auth.createResetToken(email, support.clientIp(headers));
        if (result.error() != null) {
            return support.error(400, result.error());
        }
        boolean emailSent = false;
        String requestFrontendOrigin = support.frontendOrigin(headers);
        try {
            UserAccount user = auth.userByEmail(email);
            emailService.sendPasswordReset(user.email, user.username, result.token(), requestFrontendOrigin);
            emailSent = true;
        } catch (Exception e) {
            org.jboss.logging.Logger.getLogger(PasswordResetController.class)
                    .error("Unable to send password-reset email", e);
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("success", emailSent);
        body.put("message", emailSent ? "Se ha enviado un enlace de recuperación a tu correo electrónico."
                : "No se pudo enviar el correo electrónico. Verifica tu configuración de email o contacta al administrador.");
        if (!emailSent && support.exposeDevelopmentTokens()) {
            body.put("devToken", result.token());
            body.put("devResetUrl", requestFrontendOrigin + "/reset-password?token=" + support.encode(result.token()));
        }
        return Response.status(emailSent || support.exposeDevelopmentTokens() ? 200 : 500).entity(body).build();
    }

    @GET
    @Path("/validate-reset-token")
    public Response validateResetToken(@QueryParam("token") String token) {
        boolean valid = auth.isResetTokenValid(token);
        return Response.ok(Map.of("success", true, "valid", valid,
                "message", valid ? "Token válido" : "Token inválido o expirado")).build();
    }

    @POST
    @Path("/reset-password")
    public Response resetPassword(PasswordResetRequest request) {
        try {
            if (request == null) {
                return support.error(400, "Datos inválidos");
            }
            boolean reset = auth.resetPassword(request.token(), request.password(), request.confirmPassword());
            if (!reset) {
                return support.error(400, "Token inválido, expirado o ya utilizado");
            }
            return Response.ok(Map.of("success", true, "message", "Contraseña restablecida exitosamente")).build();
        } catch (AuthService.AuthException e) {
            return support.error(e.status(), e.getMessage());
        }
    }
}
