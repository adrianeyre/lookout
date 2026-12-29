# Lookout

Lookout is a self-hosted web app that shows the health of the single Linux server it runs on and the Docker containers on that server.

## Language

**Host**:
The single Linux server the dashboard is deployed on and monitors.
_Avoid_: Machine, box, node, server (when ambiguous)

**Host Metric**:
A live measurement of the Host's resources, such as memory usage or disk space.
_Avoid_: Stat, health data

**Container**:
A running or stopped instance created from an Image. Containers are what the dashboard lists and controls.
_Avoid_: Docker image (when meaning a running thing), app, service

**Image**:
The template a Container is created from, identified by repository and tag.
_Avoid_: Container (when meaning the template)

**Compose Project**:
A group of Containers started together from one Docker Compose file. The dashboard groups Containers by Compose Project.
_Avoid_: Stack, app, group

**Flagged Container**:
A Container that needs attention because it is unhealthy, restarting, or exited with a non-zero code.
_Avoid_: Broken, failed, down

**Hostile Container**:
A Container on the Host whose labels, name, environment or logs are written to attack Lookout or the person viewing it.
_Avoid_: Malicious app, bad container

**Unused volume**:
A Docker volume that no Container, running or stopped, mounts. It is listed on the Containers page and can be deleted there.
_Avoid_: Dangling volume, orphan

**Container Action**:
An operation that changes a Container's state: start, stop, restart, or remove.
_Avoid_: Command, operation, control

**Host Service**:
A program systemd runs on the Host as a named service, outside Docker. A Container is never a Host Service.
_Avoid_: Service (on its own), daemon, process, unit

**Host Service Action**:
An operation that changes a Host Service's state: start, stop or restart.
_Avoid_: Kill, command, control

**Protected Host Service**:
A Host Service that Lookout lists but never changes, because the Host, Docker or the operator's way back in depends on it.
_Avoid_: System service, locked, critical

**Temporary File**:
A file or folder directly inside the Host's `/tmp` or `/var/tmp`, with everything in it.
_Avoid_: Cache, junk, scratch

**Purge**:
To delete, for good, every Temporary File that nothing has used for the chosen number of days. Only Temporary Files are ever purged.
_Avoid_: Clean, prune (that is Docker's, which Lookout never does), clear

**Project Website**:
The public static page that describes Lookout and how to install it. It is separate from the dashboard, which is never public.
_Avoid_: Site (when ambiguous), landing page, docs site

**Live Window**:
The short, in-memory span of recent Host Metric samples used for sparklines. It is lost when the dashboard restarts.
_Avoid_: History, retention

**Hosted Site**:
A website served from the Host that Lookout checks, found from a Container's Traefik or `lookout.url` labels or listed in `LOOKOUT_SITES`.
_Avoid_: Site, website, endpoint

**Flagged Hosted Site**:
A Hosted Site that needs attention because it is down or its TLS certificate is at red (expired, expiring soon, untrusted or for another hostname).
_Avoid_: Broken site, outage

**Widget**:
One section of a dashboard page, such as CPU or the Container list, that the reader can move, resize, pin or hide on the Grid. It is a way of arranging the screen; its place is kept in the browser.
_Avoid_: Panel, card (that is how a section looks), tile

**Grid**:
The 12 columns and rows every Widget snaps to, and the Widgets menu that shows or hides them. Each page has its own.
_Avoid_: Dashboard (the whole app), layout (on its own)

**Site Stats**:
A Hosted Site's figures over time: visitors, page views, requests, uptime and its size, kept as hourly and daily totals in `LOOKOUT_DATA_DIR`, and shown on its Site Stats page.
_Avoid_: Analytics, metrics (those are Host Metrics), history (on its own)

**Visitor**:
A distinct client address (an IPv6 /64 counting as one) among the human requests for a Hosted Site in one hour or day, from the reverse proxy's access logs. Bots and Lookout's own checks are never Visitors.
_Avoid_: User (that is an account in an app), session, unique

**Page View**:
A successful `GET` of a Hosted Site, by a person, answered with HTML.
_Avoid_: Hit, request (every request counts as one)

**Requests Log**:
A Hosted Site's latest requests, read from the reverse proxy's access logs when its Site Stats page asks, and never stored.
_Avoid_: Access log (that is the proxy's file), Container logs, history

**Site Size**:
The disk and Docker space a Hosted Site takes: its Compose Project's volumes, Images and writable layers, or the folder it serves. It is measured once a day and on Measure now.
_Avoid_: Footprint, usage

**Alert**:
An email Lookout sends when a problem on the Host has lasted. Each kind is turned on or off in Settings, and one Alert can hold several problems.
_Avoid_: Notification, alarm, warning (that is amber on a page)
