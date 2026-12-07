package org.benchmark.controller.login.nextjs;

import jakarta.inject.Inject;
import io.smallrye.common.annotation.Blocking;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.Response;
import org.benchmark.auth.AuthService;
import org.benchmark.controller.login.AuthControllerSupport;
import org.benchmark.controller.login.AuthRequests.LoginRequest;

import java.util.LinkedHashMap;
import java.util.Map;

@Path("/api/auth")
public class WebAuthController {
    @Inject
    AuthService auth;

    @Inject
    AuthControllerSupport support;

    @POST
    @Path("/login")
    public Response login(LoginRequest request) {
        try {
            AuthService.LoginResult result = auth.loginWeb(request == null ? null : request.email(),
                    request == null ? null : request.password());
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("success", true);
            body.put("message", "Login exitoso");
            body.put("redirectUrl", auth.redirectFor(result.user().id, request == null ? null : request.appSlug()));
            body.put("user", auth.userDto(result.user(), true));
            return Response.ok(body)
                    .header("Set-Cookie", support.authCookie(result.token(), AuthControllerSupport.TOKEN_TTL_SECONDS))
                    .build();
        } catch (AuthService.AuthException e) {
            return support.loginError(e, true);
        }
    }

    @GET
    @Path("/check")
    public Response check(@Context HttpHeaders headers) {
        return support.check(headers, true);
    }

    @POST
    @Path("/logout")
    public Response logout(@Context HttpHeaders headers) {
        auth.revoke(support.tokenFrom(headers));
        return Response.ok(Map.of("success", true, "message", "Sesión cerrada exitosamente"))
                .header("Set-Cookie", support.authCookie("", 0))
                .header("Set-Cookie", support.clearLegacyAuthCookie())
                .build();
    }

    @POST
    @Path("/resend-verification")
    @Blocking
    public Response resendVerification(Map<String, String> request) {
        return support.resendVerification(request);
    }
}
