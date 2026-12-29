---
status: accepted
---

# Temporary files are purged by an optional helper, by age only

The operator wants to free disc space from the page that shows it is short. What programs leave in `/tmp` and `/var/tmp` is the safest space to give back, but Lookout sees the Host through a read-only mount, as a user with no rights over other users' files ([ADR-0003](./0003-deploy-as-container-with-host-access.md)). It cannot even measure most of them.

**The helper.** An optional Compose override, `compose.temp-files.yaml`, runs a second Container from the Lookout Image, as [ADR-0019](./0019-host-services-through-an-optional-helper.md) does for Host Services. It mounts the Host's `/tmp` and `/var/tmp`, and nothing else of the Host's. It has no network, a read-only filesystem, and two capabilities: `DAC_OVERRIDE`, to enter folders only their owner may, and `FOWNER`, to delete other users' files where the sticky bit is set. It listens on a Unix socket that only Lookout may open. It is not the Host Services helper: that one's risk was accepted for exactly the operations it has, and neither needs the other's access.

**Two requests.** Report what is there, and purge what nothing has used for 1, 7 or 30 days. No request names something to delete, so Lookout cannot aim it.

**What is deleted** is decided by the helper, for each file or folder directly inside the two:

- **Whole or not at all.** A folder goes only when nothing in it was read, written or changed within the age. Deleting the old files out of a folder still in use, as systemd's own cleaning does, breaks programs.
- **Kept whatever its age:** anything holding a socket, a pipe or a device; anything with something mounted in it; what systemd, snap, X and Podman keep there; what a Container, running or stopped, mounts; and anything that could not be read whole.
- **If in doubt, nothing.** If the helper cannot read its mounts, or Docker cannot say what Containers mount, the purge is refused.

**Any user can write in these folders,** so what is in them is treated as hostile. Links are deleted, never followed. Folders are opened without following links and everything in them is reached through the open handle, as in the folder scan, and all of it is checked again just before it is deleted.

**The page** is a Widget on the Host page beside Docker disc: what each folder holds, the age, and Purge, which first lists the largest items that would go. Without the helper it says how to add one.

## Considered options

- **Mount `/tmp` read-write into Lookout itself:** Lookout's user could delete only its own files, and making it root undoes ADR-0003.
- **Add it to the Host Services helper:** one Container fewer, but it would give the one that talks to systemd the Host's files, and the other way round.
- **Ask systemd to run `systemd-tmpfiles-clean.service`:** no new access with the Host Services helper, but its ages are the Host's (often 10 and 30 days), it cannot say what it would delete, and it deletes files out of folders in use.
- **Let the reader choose items:** a request would then name paths, and a compromised Lookout could choose them too.
- **Caches, logs and package archives as well:** each has a tool that knows what is safe (`apt clean`, `journalctl --vacuum-size`). They are not temporary files.

## Consequences

- With the helper, whoever controls Lookout can delete temporary files unused for a day or more. They cannot read them, and learn only the names, sizes and ages of the largest. Lookout could also leave out what Containers mount, as the helper has only its word for that.
- A program that keeps a file for longer than the age without touching it can lose it. One that still has it open keeps its contents, and the space is freed when it closes it.
- On a Host where `/tmp` is in memory (tmpfs), purging it frees memory, not disc space.
- A Host whose files are mounted `noatime` does not record reads, so there a file only ever read looks unused.
- The helper has unit tests and a trial in Docker, but no security review of its own yet. The next pen-test round, on 25 February 2027 at the latest, covers it.
