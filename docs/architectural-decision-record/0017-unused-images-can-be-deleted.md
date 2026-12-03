---
status: accepted
---

# Images no Container uses can be deleted

Operators asked to clean up Images from the Docker page: old versions left after an upgrade, and untagged leftovers from builds. Until now that meant `docker rmi` on the Host. [ADR-0016](./0016-docker-page-lists-images.md) made the Images Widget read-only; this changes that, for unused Images only.

The Images Widget gains an **In use** column, first, with a solid green dot on each row whose Image a Container, running or stopped, was created from. The column's heading is hidden text, read by screen readers but not shown. The dot's title and hidden text name those Containers. Each row whose Image nothing uses has **Delete**.

When any Image is unused, the Widget has **Delete all**. Typing `all unused Images` to confirm, it sends each unused Image, newest first and one at a time, through the same delete as its own Delete button, so every server check below applies to each. An Image that has already gone (taken with one built on it) is skipped; any the server refuses are named. It never prunes: it deletes only the Images the page listed as unused.

- **What counts as unused:** no Container, **running or stopped**, was created from it. A stopped Container's Image is still that Container's, as with volumes ([ADR-0015](./0015-unused-volumes-can-be-deleted.md)). Lookout's own Image is always in use.
- **Deleting an Image, not a tag.** Delete removes the Image by its ID, and with it every name and tag it has; the dialog lists them. Docker refuses, and Lookout shows its message, when the Image's tags are in more than one repository, or when other Images are built on it. Removing one tag of several stays a job for `docker rmi`.
- **The server checks, not just the page.** `POST /api/images/{64 hex digits}/delete` takes the Image ID and, typed to confirm, one of its names as `name:tag` (or its short ID if it has none). It needs a session and passes the `Origin` check like every action. It answers 404 for anything that is not an Image ID on the Host, 400 unless the typed name is one of that Image's, and 409 if any Container was created from it, naming them. The check is made on a fresh list of every Container, just before deleting. One delete runs at a time.
- **Never forced.** Lookout sends `DELETE /images/sha256:{id}?force=false&noprune=false`, as `docker rmi` does: Docker refuses an Image a Container uses, so one that came into use in between is not deleted either, and untagged parent layers nothing else uses go with it.
- **By ID only.** Lookout never sends a name to `DELETE /images`, so a name moved to another Image between the page loading and the delete cannot take the wrong one, and the socket proxy can allow exactly `sha256:` and 64 hex digits.

This widens [ADR-0005](./0005-container-actions-without-shell.md) once more. Deleting an **unused Image** joins deleting an unused volume as the only changes Lookout can make besides the Container Actions. It carries the same guard-rails. Pulling, tagging, pushing, building, pruning (`docker image prune`), forced deletes and deleting an Image a Container uses stay impossible.

## Consequences

- A compromised Lookout, or anyone with a session, can delete any Image no Container uses. One pulled from a registry can be pulled again; one built on the Host, or a version no longer published, cannot. The dialog says so.
- The socket proxy ([ADR-0011](./0011-optional-docker-socket-proxy.md)) allows `DELETE /images/sha256:{64 hex digits}`. It cannot see the query, so `force=true` would pass it; only Lookout's code sends `force=false`. With force, Docker still refuses an Image a running Container uses, but would untag one only stopped Containers use; the accepted risk is no larger than removing those stopped Containers, which Lookout can already do.
