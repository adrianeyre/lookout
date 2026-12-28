# v1.14 security review: Host Services

Host Services ([PRD §15](product-requirements-document/lookout.md#15-host-services), [ADR-0019](architectural-decision-record/0019-host-services-through-an-optional-helper.md)) give Lookout:

- **A page and an API** that list the programs systemd runs on the Host. In the default install this reads files through the existing `/host` mount and adds no access.
- **An optional helper**, a second Container that is root and can use the Host's D-Bus. It is root-equivalent on the Host.
- **A Unix socket** between the two, which is now worth protecting.

This review covers the three (issue #53), before release. It asks what someone who already controls Lookout could do, so most probes talk to the helper directly and skip every check in Lookout.

Reviewed: 27 December 2026, at the commit that adds this file. The probes ran on a disposable virtual machine, not on a Host in use: Ubuntu 26.04.1, systemd 259, Docker 29.1.3 with AppArmor, on amd64. [`pen-test/host-services/probe.sh`](../pen-test/host-services/probe.sh) runs them, with the shipped Compose files. All 118 checks passed with `compose.yaml`, and again with `compose.socket-proxy.yaml` added.

## Checklist

"Probe" is `probe.sh`, against a real systemd. The rest are unit tests, which use a fake D-Bus.

| # | Item | Result | Evidence |
| --- | --- | --- | --- |
| 1 | **Protected by name** | Pass | Probe: Stop, Restart and Start of `docker`, `containerd`, `dbus`, `polkit`, `ssh`, `systemd-*`, `user@1000`, `getty@tty1`, `rescue` and the others installed there are refused, and all still run. Every entry on the fixed list, running or not: `what it refuses › every action on …`. The list itself: `has exactly the agreed fixed list`. |
| 2 | **Protected by alias** | Pass | Probe: `sshd` for `ssh`, `dbus-org.freedesktop.login1` for `systemd-logind`, and an alias of one that `LOOKOUT_PROTECTED_SERVICES` names. Protection is decided on every name systemd has for the unit, not on the one asked for (`an alias of a protected one, in either direction`). |
| 3 | **Protected through others** | Pass | Probe: stopping or restarting what a protected one requires, and starting what conflicts with one. Unit tests add longer chains, `PartOf`, shared sockets, and what starts when a unit ends (`stopping what a protected one depends on, however far away`, and the five after it). |
| 4 | **`LOOKOUT_PROTECTED_SERVICES`** | Pass | It only adds (`adds names, and cannot take one away`). An invalid entry stops the helper from starting (`refuses the entry …, naming the setting`). |
| 5 | **Taking the Host down** | Pass | Probe: starting `systemd-poweroff` or `systemd-reboot`, and stopping a unit with `SuccessAction=poweroff`, are refused (`what would restart, power off or drop the Host to a rescue shell`). |
| 6 | **Nothing but three actions** | Pass | A request has an exact form, and anything extra is refused before D-Bus is called (`requests › refuses …`; probe: 14 malformed requests). The helper's code calls only `StartUnit`, `StopUnit`, `RestartUnit` and reads (`never enables, disables, masks, edits or reloads anything`). |
| 7 | **Oversized and slow requests** | Pass | Probe: 1 MiB in one line, a request that never ends, and 200 slow connections at once. Each is closed, the helper still answers and its process never restarted. Limits: 32 KiB, 5 s, 16 connections, one action and two lists at a time. |
| 8 | **Who can open the socket** | Pass | Probe: the socket is `0660` and its folder `0750`, both root and group 65532. Refused: an unprivileged Host user (at the volume's path and through `/proc/<pid>/root`), another Container as root without the volume, and Containers as UID 65532 and 1000 with the Host's `/` mounted. |
| 9 | **Lookout's own access** | Pass | Probe: with the helper installed Lookout still runs as 65532 with no capabilities and Docker's default AppArmor profile, mounts nothing of D-Bus, and is refused by D-Bus when it tries the socket under `/host`. `i1-configuration.test.ts` keeps `compose.host-services.yaml` that way, and the default install without any of it. |
| 10 | **The helper's Container** | Pass | Probe: no network, read-only, no effective capabilities, not privileged, and two mounts: the D-Bus socket and the shared volume. Lookout refuses to stop it from the Containers page (`lookout.self`). |
| 11 | **The API** | Pass | Probe and `app-host-services.test.ts`: 401 without a session, 403 from another `Origin` or for a protected one, 404 for an unknown name or action, 409 during another action. The page and API are in the v1 walk over every protected route. |
| 12 | **Hostile names and descriptions** | Pass | A name outside systemd's own characters is refused or left out. A description is text wherever it is shown (`shows a hostile name and description as text`), under the same Content Security Policy. |
| 13 | **Leaks** | Pass | What D-Bus said goes only to the log (`answers a failure or a timeout in plain words, never D-Bus's own`). The list reads no process's `cmdline` or `environ` (`read nothing but cgroup and stat`). There are no logs to read, as the journal can hold secrets. |
| 14 | **Forged answers** | Pass | Any process on the Host may send D-Bus signals. How a job ended is believed only from systemd's own connection (`believes only systemd about how a job ended`). |

## Findings fixed before release

- **Any instance of a template could be started.** `name@anything.service` passes `anything` to a program that runs as root, so whoever held the socket could choose its words. The helper now starts an instance only if it failed, was stopped here, or something on the Host asks for it (probe: `an instance nothing asks for`).
- **A Restart could stop a Protected Host Service.** Restart was checked only against what restarts along with a unit, not against everything that stops with it. It is now checked against both.
- **Stop left behind what stopped along with it.** The dependents' own sockets went on listening, so using one started both again, and the dependents vanished from the page. Their sockets are now stopped too, and they stay listed with Start.
- **Stop failed after the socket had stopped.** With a real systemd, a Host Service with a socket lost the socket and kept running, because the helper subscribed to systemd's signals twice. Only the probe found it: the fake D-Bus was more forgiving. It is now as strict.

## Accepted risks (by design)

- **A compromised Lookout can stop, start or restart any Host Service that is not protected.** That includes starting an installed one that was not running, which ADR-0019 accepted and this review looked at again. It is **still accepted**, now without instances (above) and without units that take the Host down:
  - Only programs the Host's owner or a package installed can be started, with the settings they already have. The helper passes on no words, files or environment.
  - Starting only what was stopped through Lookout is not enough: the helper keeps that in memory, so after it restarts Start would fail, and asking Lookout to remember it would let a compromised Lookout answer.
  - What is left is starting something installed but deliberately off, such as a file server. Name it in `LOOKOUT_PROTECTED_SERVICES`, or mask it (`systemctl mask`), which systemd then refuses.
  - It **stops being true** if the helper gains another operation, and is revisited by the next pen-test round, on 25 February 2027 at the latest.
- **The helper runs without AppArmor.** D-Bus cannot be reached with Docker's default profile. A profile of its own would have to be installed on the Host by hand. What is left is no network, no capabilities, a read-only filesystem and one Host socket.
- **Without AppArmor on the Host** (Fedora, or with it turned off), nothing but polkit stands between Lookout's own user and D-Bus, with or without the helper, as for any user on the Host. An ordinary user was refused a stop on the test machine ("requires interactive authentication"). SELinux Hosts were not tested.
- **A stop is not a lock.** A timer, a path unit, D-Bus activation, another program or a package update can start a Host Service again. The page says a stop lasts until the next boot at most, and shows it running if it runs.
- **A change between the check and the action.** The helper reads a unit's dependencies, then asks systemd. Someone who changes unit files in that moment could get past the check, but only root can.
- **A compromised Lookout can keep the helper busy** by holding its 16 connections. That only stops Lookout's own actions.

## Since this review: a page for each Host Service

`/services/<name>` and `GET /api/host-services/<name>` were added after v1.14. The probes on a real systemd have **not** been run again for them; the evidence is unit tests and the next pen-test round covers the rest.

- **No new operation.** The helper still takes only `list` and `action`. Each answer in the list gains systemd's exact state, the restart count and, for a failed one, why. They are read one named property at a time, never with `GetAll` on the service, which would include `Environment` and `ExecStart` (`says why one failed and how often it was restarted, asking for nothing else of it`).
- **Unit files are read, and can hold secrets.** Only an exact list of settings is kept from one, so `Environment=` and `ExecStart=` never leave the reader (`keeps nothing else from the file`, `none of the unit file's secrets`).
- **The name in the URL picks a file.** It must be a valid Host Service name, which allows no slash, and is only looked for in systemd's folders. Links are followed as Host paths and never outside the Host root (`never outside the Host`).
- **Documentation links** are links only when they are `http` or `https` (`links only web addresses in the documentation`).
- **Nothing more can be started from it.** Start is not offered for one that is only installed (`never offers Start for one the list does not have`). What the API accepts is unchanged, and is the first accepted risk above.

## How to repeat this review

```sh
pnpm test        # apps/server/src/host-services, app-host-services.test.ts, ServicesPage.test.tsx, i1-configuration.test.ts
pnpm test:e2e    # e2e/services.spec.ts
```

And on a disposable Linux virtual machine with Docker, never on a Host in use, in a folder with the three Compose files, `probe.sh` and the Image loaded as `lookout:pen-test`:

```sh
sudo sh probe.sh socket-proxy
sudo sh probe.sh && sudo reboot
sudo sh probe.sh after-reboot
```
