package org.benchmark.controller.jremote;

import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.PATCH;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.benchmark.controller.jremote.JRemoteDtos.DeviceAccessResponse;
import org.benchmark.controller.jremote.JRemoteDtos.ShareDeviceAccessRequest;
import org.benchmark.controller.jremote.JRemoteDtos.UpdateDeviceAccessRequest;
import org.benchmark.jremote.JRemoteDeviceAccessService;
import org.benchmark.jremote.JRemoteConnectionSessionService;
import org.benchmark.jremote.JRemoteException;

import java.util.List;
import java.util.UUID;

@Path("/api/jremote/devices/{publicId}/access")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class JRemoteDeviceAccessController {
    @Inject
    JRemoteDeviceAccessService accessService;

    @Inject
    JRemoteControllerSupport support;

    @Inject
    JRemoteConnectionSessionService sessions;

    @Inject
    JRemoteSignalingHub signalingHub;

    @GET
    public List<DeviceAccessResponse> list(@PathParam("publicId") String publicId,
                                           @Context HttpHeaders headers) {
        return accessService.listAccess(support.requireUserId(headers), support.parsePublicId(publicId))
                .stream()
                .map(DeviceAccessResponse::from)
                .toList();
    }

    @GET
    @Path("/users/{userId}")
    public DeviceAccessResponse getUserAccess(@PathParam("publicId") String publicId,
                                              @PathParam("userId") long userId,
                                              @Context HttpHeaders headers) {
        return DeviceAccessResponse.from(accessService.getUserAccess(
                support.requireUserId(headers), support.parsePublicId(publicId), userId));
    }

    @POST
    public Response share(@PathParam("publicId") String publicId,
                          ShareDeviceAccessRequest request,
                          @Context HttpHeaders headers) {
        if (request == null || request.userId() == null) {
            throw new JRemoteException(400, "Usuario y permiso requeridos");
        }
        var entry = accessService.share(support.requireUserId(headers),
                support.parsePublicId(publicId), request.userId(), request.permission(), request.expiresAt());
        terminateSessions(support.parsePublicId(publicId), entry.userId());
        return Response.status(Response.Status.CREATED)
                .entity(DeviceAccessResponse.from(entry))
                .build();
    }

    @PATCH
    @Path("/{accessId}")
    public DeviceAccessResponse update(@PathParam("publicId") String publicId,
                                       @PathParam("accessId") long accessId,
                                       UpdateDeviceAccessRequest request,
                                       @Context HttpHeaders headers) {
        if (request == null) {
            throw new JRemoteException(400, "Datos del permiso requeridos");
        }
        var entry = accessService.updateAccess(
                support.requireUserId(headers), support.parsePublicId(publicId), accessId,
                request.permission(), request.expiresAt());
        terminateSessions(support.parsePublicId(publicId), entry.userId());
        return DeviceAccessResponse.from(entry);
    }

    @DELETE
    @Path("/{accessId}")
    public Response revoke(@PathParam("publicId") String publicId,
                           @PathParam("accessId") long accessId,
                           @Context HttpHeaders headers) {
        var entry = accessService.revokeAccess(support.requireUserId(headers),
                support.parsePublicId(publicId), accessId);
        terminateSessions(support.parsePublicId(publicId), entry.userId());
        return Response.noContent().build();
    }

    private void terminateSessions(UUID devicePublicId, long userId) {
        for (var sessionId : sessions.terminateForAccessChange(devicePublicId, userId)) {
            signalingHub.terminate(sessionId, "access-revoked");
        }
    }
}
