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
import org.benchmark.controller.jremote.JRemoteDtos.CreateCredentialRequest;
import org.benchmark.controller.jremote.JRemoteDtos.CreateDeviceRequest;
import org.benchmark.controller.jremote.JRemoteDtos.CredentialResponse;
import org.benchmark.controller.jremote.JRemoteDtos.DeviceRegistrationResponse;
import org.benchmark.controller.jremote.JRemoteDtos.DeviceResponse;
import org.benchmark.controller.jremote.JRemoteDtos.UpdateDeviceRequest;
import org.benchmark.jremote.JRemoteAgentCredentialService;
import org.benchmark.jremote.JRemoteDeviceService;
import org.benchmark.jremote.JRemoteException;

import java.util.List;

@Path("/api/jremote/devices")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class JRemoteDeviceController {
    @Inject
    JRemoteDeviceService devices;

    @Inject
    JRemoteControllerSupport support;

    @POST
    public Response register(CreateDeviceRequest request, @Context HttpHeaders headers) {
        if (request == null) {
            throw new JRemoteException(400, "Datos del dispositivo requeridos");
        }
        long userId = support.requireUserId(headers);
        JRemoteDeviceService.Registration registration = devices.register(
                userId, request.deviceName(), request.hostname(), request.operatingSystem(),
                request.osVersion(), request.architecture(), request.agentVersion(),
                request.installationId());
        var credential = registration.credential();
        var credentialResponse = credential == null ? null
                : new CredentialResponse(credential.id(), credential.token(), credential.expiresAt());
        return Response.status(registration.alreadyRegistered()
                        ? Response.Status.OK : Response.Status.CREATED)
                .entity(new DeviceRegistrationResponse(true,
                        DeviceResponse.from(new JRemoteDeviceService.VisibleDevice(
                                registration.device(), "OWNER")),
                        credentialResponse, registration.alreadyRegistered()))
                .build();
    }

    @GET
    public List<DeviceResponse> list(@Context HttpHeaders headers) {
        long userId = support.requireUserId(headers);
        return devices.listVisible(userId).stream().map(DeviceResponse::from).toList();
    }

    @GET
    @Path("/{publicId}")
    public DeviceResponse get(@PathParam("publicId") String publicId, @Context HttpHeaders headers) {
        return DeviceResponse.from(devices.get(
                support.requireUserId(headers), support.parsePublicId(publicId)));
    }

    @PATCH
    @Path("/{publicId}")
    public DeviceResponse update(@PathParam("publicId") String publicId, UpdateDeviceRequest request,
                                 @Context HttpHeaders headers) {
        if (request == null) {
            throw new JRemoteException(400, "Datos de actualización requeridos");
        }
        long userId = support.requireUserId(headers);
        var visible = devices.update(userId, support.parsePublicId(publicId),
                request.deviceName(), request.hostname());
        return DeviceResponse.from(visible);
    }

    @POST
    @Path("/{publicId}/disable")
    public DeviceResponse disable(@PathParam("publicId") String publicId, @Context HttpHeaders headers) {
        var visible = devices.setEnabled(
                support.requireUserId(headers), support.parsePublicId(publicId), false);
        return DeviceResponse.from(visible);
    }

    @POST
    @Path("/{publicId}/enable")
    public DeviceResponse enable(@PathParam("publicId") String publicId, @Context HttpHeaders headers) {
        var visible = devices.setEnabled(
                support.requireUserId(headers), support.parsePublicId(publicId), true);
        return DeviceResponse.from(visible);
    }

    @POST
    @Path("/{publicId}/credentials")
    public CredentialResponse issueCredential(@PathParam("publicId") String publicId,
                                              CreateCredentialRequest request,
                                              @Context HttpHeaders headers) {
        long userId = support.requireUserId(headers);
        String name = request == null ? null : request.name();
        JRemoteAgentCredentialService.IssuedCredential credential =
                devices.issueCredential(userId, support.parsePublicId(publicId), name);
        return new CredentialResponse(credential.id(), credential.token(), credential.expiresAt());
    }

    @DELETE
    @Path("/{publicId}/credentials/{credentialId}")
    public Response revokeCredential(@PathParam("publicId") String publicId,
                                     @PathParam("credentialId") long credentialId,
                                     @Context HttpHeaders headers) {
        devices.revokeCredential(support.requireUserId(headers),
                support.parsePublicId(publicId), credentialId);
        return Response.noContent().build();
    }
}
