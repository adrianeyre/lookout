---
status: accepted
---

# Host Services are listed by Lookout and changed only by an optional helper

The operator wants to see what runs on the Host outside Docker, and to stop it, without signing in over SSH. Listing the running Host Services needs no new access: their names are in `/host/sys/fs/cgroup/system.slice`, which any user may read. Changing them does. Lookout runs as UID 65532 with no capabilities ([ADR-0003](./0003-deploy-as-container-with-host-access.md)), and the Host's D-Bus refuses it.

**The helper.** An optional Compose override, `compose.host-services.yaml`, runs a second Container from the Lookout Image with a different command. It alone mounts the Host's system D-Bus socket. It listens only on a Unix socket in a `tmpfs` volume that it and Lookout share, like the Docker socket proxy ([ADR-0011](./0011-optional-docker-socket-proxy.md)). It has no network, no capabilities and a read-only filesystem, and carries `lookout.self=true`. It accepts two things: list the Host Services, and start, stop or restart one by name. Without it the page is read-only.

**Host Service Actions** are start, stop and restart:

- Stop is systemd's own: it asks, then kills after the service's timeout. There is no separate force kill, because systemd may restart a killed service at once.
- Stop also stops the sockets that would start the service again, and Start brings them back.
- Nothing is enabled or disabled, so a stop lasts until the next boot and a reboot undoes it.

**Protected Host Services** are listed but never changed. The helper enforces this, not only Lookout or the page, and it checks everything an action would also stop, and refuses to start or stop anything that would take the Host down. The list is fixed in code: Docker and containerd, D-Bus and polkit, SSH, login sessions, every `systemd-*` service, network managers, VPNs such as Tailscale, and the rescue, emergency and debug shells. `LOOKOUT_PROTECTED_SERVICES` can add to it, never remove from it.

## Considered options

- **Root, `pid: host` and capabilities for Lookout itself:** simpler, but any flaw in the web app would then hold the Host directly, and ADR-0003 rules it out.
- **A short-lived privileged Container for each action:** nothing to install, but it needs `POST /containers/create`, which ADR-0011 blocks on purpose.
- **A helper installed on the Host as a systemd service:** confined more naturally, but it needs a manual install, its own updates and a runtime on the Host.
- **Listing and killing processes:** hundreds of rows, and systemd or Docker restarts much of what is killed.
- **An allowlist of services that may be changed:** safer, but nothing would work until it was configured.

## Consequences

- **The helper is root-equivalent on the Host.** It runs as root and needs `apparmor=unconfined`, because Docker's default AppArmor profile blocks D-Bus (tested on Ubuntu, 27 December 2026: with it, D-Bus answers "An AppArmor policy prevents this sender"; without it, root with no capabilities is accepted, and a real stop, start and restart worked). What protects it is that only Lookout can reach it, and how little it accepts.
- With the helper and the Docker socket proxy, a compromised Lookout could also stop, start or restart any Host Service that is not protected, including starting an installed one that was not running. An instance such as `backup@anything` is the exception, because its name is an argument: the helper starts one only if it failed, was stopped here, or something on the Host asks for it. Lookout could not run commands, change unit files, or touch a Protected Host Service. This is **accepted**, and was again by the [security review](../security-review-v1.14.md) before release; it **stops being true** if the helper gains another operation, and is revisited by the next pen-test round, on 25 February 2027 at the latest.
- Without the helper, failed Host Services are not shown: a failed service has no cgroup to find.
- Lookout keeps the names of Host Services it stopped in `LOOKOUT_DATA_DIR`, so they stay listed with a Start button after it restarts.
- **A Host Service's own page adds no operation and no access.** Its figures and unit file come from `/host`. The helper's list now also gives systemd's exact state, its restart count, and for a failed one its result and exit code or signal. The helper asks systemd for those properties by name, never for all of them, because a service's others include its environment and command. Unit files can hold secrets too, so Lookout keeps only the settings it shows or follows. The acceptance above therefore still holds.
- Failed Host Services raise no Alert and are not in the header summary. Some fail harmlessly, so that would first need a way to ignore them.
- Hosts without systemd have no Host Services page content, only a note saying why.
