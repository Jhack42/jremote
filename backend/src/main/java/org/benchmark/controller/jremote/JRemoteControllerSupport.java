package org.benchmark.controller.jremote;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import jakarta.ws.rs.core.HttpHeaders;
import org.benchmark.auth.AuthService;
import org.benchmark.auth.UserAccount;
import org.benchmark.controller.login.AuthControllerSupport;
import org.benchmark.jremote.JRemoteException;

import java.util.Optional;
import java.util.UUID;

@ApplicationScoped
public class JRemoteControllerSupport {
    @Inject
    AuthService auth;

    @Inject
    AuthControllerSupport authSupport;

    public long requireUserId(HttpHeaders headers) {
        Optional<UserAccount> user = auth.currentUser(authSupport.tokenFrom(headers));
        if (user.isEmpty()) {
            throw new JRemoteException(401, "Debes iniciar sesión para acceder a JRemote");
        }
        return user.get().id;
    }

    public String bearerToken(HttpHeaders headers) {
        String token = authSupport.bearerToken(headers);
        if (token == null || token.isBlank()) {
            throw new JRemoteException(401, "Credencial de agente requerida");
        }
        return token;
    }

    public UUID parsePublicId(String value) {
        try {
            return UUID.fromString(value);
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new JRemoteException(400, "Identificador de dispositivo inválido");
        }
    }
}
