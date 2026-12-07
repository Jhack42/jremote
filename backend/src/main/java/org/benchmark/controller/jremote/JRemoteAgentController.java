package org.benchmark.controller.jremote;

import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import org.benchmark.controller.jremote.JRemoteDtos.AgentHeartbeatResponse;
import org.benchmark.controller.jremote.JRemoteDtos.HeartbeatRequest;
import org.benchmark.controller.jremote.JRemoteDtos.PendingRemoteSessionResponse;
import org.benchmark.jremote.JRemoteAgentCredentialService;
import org.benchmark.jremote.JRemoteConnectionSessionService;
import org.benchmark.jremote.JRemoteDeviceService;
import org.benchmark.jremote.JRemoteDeviceStatus;
import org.benchmark.jremote.JRemoteException;

import java.util.Locale;
import java.util.List;

@Path("/api/jremote/agent")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class JRemoteAgentController {
    @Inject
    JRemoteDeviceService devices;

    @Inject
    JRemoteControllerSupport support;

    @Inject
    JRemoteAgentCredentialService credentials;

    @Inject
    JRemoteConnectionSessionService sessions;

    @POST
    @Path("/heartbeat")
    public AgentHeartbeatResponse heartbeat(HeartbeatRequest request, @Context HttpHeaders headers) {
        if (request == null || request.status() == null) {
            throw new JRemoteException(400, "Estado de heartbeat requerido");
        }
        JRemoteDeviceStatus requestedStatus;
        try {
            requestedStatus = JRemoteDeviceStatus.valueOf(request.status().trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            throw new JRemoteException(400, "Estado de heartbeat no válido");
        }
        var device = devices.heartbeat(support.bearerToken(headers), requestedStatus);
        return new AgentHeartbeatResponse(true, device.publicId, device.status.name(), device.lastSeenAt);
    }

    @GET
    @Path("/sessions/pending")
    public List<PendingRemoteSessionResponse> pendingSessions(@Context HttpHeaders headers) {
        var device = credentials.authenticate(support.bearerToken(headers));
        return sessions.pendingForAgent(device).stream()
                .map(session -> new PendingRemoteSessionResponse(session.publicId().toString()))
                .toList();
    }
}
