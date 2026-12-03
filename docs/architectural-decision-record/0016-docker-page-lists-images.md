---
status: accepted
---

# The Docker page lists every Image

Operators asked to see the Images on the Host as `docker images` shows them, without a shell: which names and tags are there, which Image each one is, when it was built and how big it is.

The Docker page (the Containers page) has an **Images** Widget: a table with one row for each name and tag, as `docker images` lists them, newest first. Each row shows the **name** (the repository), the **tag**, the **Image ID** (its first 12 hex digits, the full ID on hover), when it was **created**, and its **size**. An Image with two tags is two rows with the same ID; an untagged Image is one row, named from its digest if it was pulled, and shows `<none>` where there is no name or tag.

- **Read-only.** _Amended 3 December 2026 by [ADR-0017](./0017-unused-images-can-be-deleted.md): Images no Container uses can now be deleted._ It comes from `GET /images/json`, through `GET /api/images`, which needs a session like every page. Lookout cannot pull, tag, push or delete Images, and this did not change that ([ADR-0005](./0005-container-actions-without-shell.md)).
- **Sizes are Docker's.** Each size includes the layers the Image shares with others, as `docker images` shows it, so the page does not add them up. The Host page's Docker disc card already gives the true total ([ADR-0013](./0013-daily-stats-history-on-disk.md)).
- **Fetched when the page is open**, every minute. `/images/json` without `shared-size` is quick, so nothing is cached.

## Consequences

- The socket proxy ([ADR-0011](./0011-optional-docker-socket-proxy.md)) allows `GET /images/json`. It changes nothing, and shows nothing `GET /system/df` did not already: Image IDs, names and tags, creation times and sizes.
- An Image's name and tag are chosen by whoever built or tagged it, so the page treats them as untrusted text, like a Hostile Container's labels: escaped, and isolated with `<bdi>`.
