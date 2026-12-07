package org.benchmark.controller.jremote;

import jakarta.inject.Inject;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.DELETE;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.POST;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.HttpHeaders;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import org.benchmark.controller.jremote.JRemoteDtos.FavoriteMutationResponse;
import org.benchmark.controller.jremote.JRemoteDtos.FavoriteResponse;
import org.benchmark.jremote.JRemoteFavoriteService;

import java.util.List;

@Path("/api/jremote/favorites")
@Consumes(MediaType.APPLICATION_JSON)
@Produces(MediaType.APPLICATION_JSON)
public class JRemoteFavoriteController {
    @Inject
    JRemoteFavoriteService favorites;

    @Inject
    JRemoteControllerSupport support;

    @GET
    public List<FavoriteResponse> list(@Context HttpHeaders headers) {
        return favorites.list(support.requireUserId(headers)).stream()
                .map(FavoriteResponse::from)
                .toList();
    }

    @POST
    @Path("/{publicId}")
    public Response add(@PathParam("publicId") String publicId, @Context HttpHeaders headers) {
        boolean created = favorites.add(support.requireUserId(headers), support.parsePublicId(publicId));
        return Response.status(created ? Response.Status.CREATED : Response.Status.OK)
                .entity(new FavoriteMutationResponse(true, !created))
                .build();
    }

    @DELETE
    @Path("/{publicId}")
    public Response remove(@PathParam("publicId") String publicId, @Context HttpHeaders headers) {
        favorites.remove(support.requireUserId(headers), support.parsePublicId(publicId));
        return Response.noContent().build();
    }
}
