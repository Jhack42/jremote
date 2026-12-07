package org.benchmark.controller.jremote;

import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.benchmark.controller.jremote.JRemoteDtos.ConnectionResponse;
import org.benchmark.controller.jremote.JRemoteDtos.CreateRemoteSessionRequest;
import org.benchmark.controller.jremote.JRemoteDtos.RemoteSessionResponse;
import org.benchmark.jremote.JRemoteConnectionSessionService;

import java.util.List;

@Path("/api/jremote/sessions")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class JRemoteSessionController {
    @Inject
    JRemoteConnectionSessionService sessions;

    @Inject
    JRemoteControllerSupport support;

    @Inject
    JRemoteSignalingHub signaling;

    @POST
    public Response create(CreateRemoteSessionRequest request, @Context HttpHeaders headers) {
        if (request == null || request.deviceId() == null) {
            throw new org.benchmark.jremote.JRemoteException(400, "Identificador de dispositivo requerido");
        }
        RemoteSessionResponse session = sessions.create(
                support.requireUserId(headers), support.parsePublicId(request.deviceId()));
        return Response.status(Response.Status.CREATED).entity(session).build();
    }

    @GET
    @Path("/recent")
    public List<ConnectionResponse> recent(@Context HttpHeaders headers) {
        return sessions.listRecent(support.requireUserId(headers));
    }

    @POST
    @Path("/end-all")
    @Consumes(MediaType.WILDCARD)
    public Response endAll(@Context HttpHeaders headers) {
        for (var sessionId : sessions.endAll(support.requireUserId(headers))) {
            signaling.terminate(sessionId, "session-ended");
        }
        return Response.noContent().build();
    }

    @GET
    @Path("/{sessionId}")
    public RemoteSessionResponse get(@PathParam("sessionId") String sessionId,
                                     @Context HttpHeaders headers) {
        return sessions.get(support.requireUserId(headers), support.parsePublicId(sessionId));
    }

    @POST
    @Path("/{sessionId}/end")
    @Consumes(MediaType.WILDCARD)
    public Response end(@PathParam("sessionId") String sessionId, @Context HttpHeaders headers) {
        var publicId = support.parsePublicId(sessionId);
        sessions.end(support.requireUserId(headers), publicId);
        signaling.terminate(publicId, "session-ended");
        return Response.noContent().build();
    }
}
