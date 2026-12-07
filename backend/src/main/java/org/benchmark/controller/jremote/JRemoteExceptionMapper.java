package org.benchmark.controller.jremote;

import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.ext.ExceptionMapper;
import jakarta.ws.rs.ext.Provider;
import org.benchmark.jremote.JRemoteException;

@Provider
public class JRemoteExceptionMapper implements ExceptionMapper<JRemoteException> {
    @Override
    public Response toResponse(JRemoteException exception) {
        return Response.status(exception.status())
                .type(MediaType.APPLICATION_JSON_TYPE)
                .entity(new JRemoteDtos.ErrorResponse(false, exception.getMessage()))
                .build();
    }
}
