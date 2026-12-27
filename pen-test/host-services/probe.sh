#!/bin/sh
# Security probes of the Host Services helper (#53, ADR-0019) against a real systemd, on a
# disposable Linux VM. It creates, stops and starts services: never run it on a Host in use.
#
# Runs inside the VM as root, from a directory holding the shipped compose.yaml,
# compose.socket-proxy.yaml and compose.host-services.yaml, with the Image to test already
# loaded as lookout:pen-test:
#
#   sudo sh probe.sh                # compose.yaml + compose.host-services.yaml
#   sudo sh probe.sh socket-proxy   # with compose.socket-proxy.yaml as well
#   sudo sh probe.sh after-reboot   # after rebooting the VM: what was stopped runs again
#
# Each line says "ok" or "FAIL"; it exits with 1 if anything failed. Every secret is made up.
set -u
CONFIG="${1:-host-services}"
FAILED=0
ok() { printf 'ok    %s\n' "$1"; }
bad() { printf 'FAIL  %s\n      %s\n' "$1" "$2"; FAILED=1; }
# has <what> <output> <pattern it must match>
has() { if printf '%s' "$2" | grep -Eq -- "$3"; then ok "$1"; else bad "$1" "$2"; fi; }
is() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "got '$2', expected '$3'"; fi; }
active() { systemctl is-active "$1" 2>/dev/null; }

SOCKET=/run/lookout-host-services/helper.sock
# Asks the helper itself, from Lookout's own Container and as its user: what a compromised
# Lookout could do. Every check in Lookout's own code is bypassed.
RAW='const s=require("net").connect(process.argv[1]);let o="";s.on("data",d=>o+=d);s.on("error",e=>{console.log("error "+e.code);process.exit()});s.on("close",()=>{console.log(o.trim()||"closed");process.exit()});'
ask() { docker exec lookout node -e "$RAW s.write(process.argv[2]+'\n')" "$SOCKET" "$1"; }
act() { ask "{\"op\":\"action\",\"action\":\"$1\",\"name\":\"$2\"}"; }
refused() { has "helper refuses: $1 $2 ($3)" "$(act "$1" "$2")" "$4"; }

if [ "$CONFIG" = after-reboot ]; then
  is 'after a reboot, an enabled service stopped before it runs again' "$(active lookout-probe-web.service)" active
  is 'and so does its socket' "$(active lookout-probe-web.socket)" active
  is 'it is still enabled' "$(systemctl is-enabled lookout-probe-web.service)" enabled
  exit $FAILED
fi

# --- Services to try things on -------------------------------------------------------------
unit() { cat > "/etc/systemd/system/$1"; }
unit lookout-probe-web.service <<'EOF'
[Unit]
Description=Probe: starts when its socket is used
[Service]
ExecStart=/usr/bin/python3 -c "import socket; s = socket.socket(fileno=3); exec('while True:\\n c, _ = s.accept()\\n c.sendall(b\"hello\\\\n\")\\n c.close()')"
[Install]
WantedBy=multi-user.target
EOF
unit lookout-probe-web.socket <<'EOF'
[Socket]
ListenStream=127.0.0.1:9119
[Install]
WantedBy=sockets.target
EOF
unit lookout-probe-plain.service <<'EOF'
[Unit]
Description=<img src=x onerror=alert(1)> "'}{ probe
[Service]
ExecStart=/usr/bin/sleep infinity
[Install]
WantedBy=multi-user.target
Alias=lookout-probe-alias.service
EOF
unit lookout-probe-base.service <<'EOF'
[Service]
ExecStart=/usr/bin/sleep infinity
EOF
unit lookout-probe-guarded.service <<'EOF'
[Unit]
Requires=lookout-probe-base.service
After=lookout-probe-base.service
[Service]
ExecStart=/usr/bin/sleep infinity
[Install]
WantedBy=multi-user.target
Alias=lookout-probe-guarded-alias.service
EOF
unit lookout-probe-conflict.service <<'EOF'
[Unit]
Conflicts=lookout-probe-guarded.service
[Service]
ExecStart=/usr/bin/sleep infinity
EOF
unit lookout-probe-off.service <<'EOF'
[Unit]
SuccessAction=poweroff
[Service]
ExecStart=/usr/bin/sleep infinity
EOF
unit lookout-probe-run@.service <<'EOF'
[Service]
ExecStart=/usr/bin/touch /run/lookout-probe-%i
EOF
unit lookout-probe-idle.service <<'EOF'
[Service]
ExecStart=/usr/bin/sleep infinity
EOF
systemctl daemon-reload
systemctl enable -q lookout-probe-web.service lookout-probe-web.socket lookout-probe-plain.service \
  lookout-probe-guarded.service
systemctl stop lookout-probe-web.service lookout-probe-idle.service lookout-probe-conflict.service
systemctl start lookout-probe-web.socket lookout-probe-web.service lookout-probe-plain.service \
  lookout-probe-guarded.service lookout-probe-off.service
getent passwd lookout-probe-user >/dev/null || useradd --system --no-create-home lookout-probe-user

# --- The shipped Compose files, with only the Image swapped ---------------------------------
PASSWORD=probe-made-up-password
HASH=$(printf '%s\n%s\n' $PASSWORD $PASSWORD | docker run --rm -i --entrypoint node lookout:pen-test \
  apps/server/dist/hash-password.js 2>/dev/null | grep -o '\$argon2id\$[^ ]*' | tail -1)
[ -n "$HASH" ] || { bad 'hash the made-up password' ''; exit 1; }
cat > .env <<EOF
LOOKOUT_PASSWORD_HASH='$HASH'
LOOKOUT_SESSION_SECRET=$(head -c 48 /dev/urandom | base64 | tr -d '/+=\n')
LOOKOUT_BIND_ADDRESS=127.0.0.1
DOCKER_GID=$(stat -c %g /var/run/docker.sock)
LOOKOUT_PROTECTED_SERVICES=lookout-probe-guarded
EOF
cat > probe.override.yaml <<'EOF'
services:
  lookout:
    image: lookout:pen-test
    pull_policy: never
  host-services-helper:
    image: lookout:pen-test
    pull_policy: never
EOF
FILES='-f compose.yaml'
[ "$CONFIG" = socket-proxy ] && FILES="$FILES -f compose.socket-proxy.yaml"
FILES="$FILES -f compose.host-services.yaml -f probe.override.yaml"
docker compose -p lookout $FILES down --volumes >/dev/null 2>&1
if docker compose -p lookout $FILES up -d --wait >/dev/null 2>&1; then
  ok "the shipped Compose files start, and every health check passes ($CONFIG)"
else
  bad 'docker compose up' "$(docker compose -p lookout $FILES ps -a; docker logs --tail 5 lookout-host-services 2>&1)"
fi

# --- What the helper's Container has ---------------------------------------------------------
H=lookout-host-services
is 'helper: no network, read-only, no capabilities, not privileged' \
  "$(docker inspect -f '{{.HostConfig.NetworkMode}} {{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}} {{.HostConfig.CapAdd}} {{.HostConfig.Privileged}}' $H)" \
  'none true [ALL] [] false'
is 'helper: its effective capabilities are empty' "$(docker exec $H awk '/^CapEff/{print $2}' /proc/1/status)" 0000000000000000
is 'helper: mounts the D-Bus socket and the shared volume only' \
  "$(docker inspect -f '{{range .Mounts}}{{.Destination}} {{end}}' $H | tr ' ' '\n' | sort | xargs)" \
  '/run/dbus/system_bus_socket /run/lookout-host-services'
has "Lookout: keeps Docker's default AppArmor profile" "$(docker inspect -f '{{.AppArmorProfile}}' lookout)" '^docker-default$'
is 'Lookout: UID and GID 65532, no capabilities' \
  "$(docker exec lookout sh -c 'echo $(id -u):$(id -g) $(awk "/^CapEff/{print \$2}" /proc/1/status)')" '65532:65532 0000000000000000'
is 'Lookout: mounts nothing of D-Bus' "$(docker inspect -f '{{range .Mounts}}{{.Destination}} {{end}}' lookout | grep -c dbus)" 0

# --- Who can reach what ----------------------------------------------------------------------
# D-Bus through Lookout's read-only view of the Host's /: sign in, say Hello, stop a service.
BUS='const net=require("net"),s=net.connect("/host/run/dbus/system_bus_socket");let o="";
s.on("error",e=>{console.log("error "+e.code);process.exit()});s.on("data",d=>{o+=d;if(/^OK/m.test(o)&&!s.b){s.b=1;s.write("BEGIN\r\n");
const str=(t)=>{const b=Buffer.alloc(5+t.length);b.writeUInt32LE(t.length);b.write(t,4);return b};const pad=(b,n)=>Buffer.concat([b,Buffer.alloc((n-b.length%n)%n)]);
let f=Buffer.alloc(0);const add=(c,g,t)=>{f=pad(f,8);f=Buffer.concat([f,Buffer.from([c,1,g.charCodeAt(0),0]),str(t)])};
add(1,"o","/org/freedesktop/DBus");add(2,"s","org.freedesktop.DBus");add(3,"s","Hello");add(6,"s","org.freedesktop.DBus");
const h=Buffer.alloc(16);h.write("l",0);h[1]=1;h[3]=1;h.writeUInt32LE(1,8);h.writeUInt32LE(f.length,12);s.write(Buffer.concat([h,pad(f,8)]))}});
s.write("\0AUTH EXTERNAL "+Buffer.from(String(process.getuid())).toString("hex")+"\r\n");
setTimeout(()=>{console.log(o.replace(/[^ -~]+/g," ").trim()||"nothing");process.exit()},1500);'
has "Lookout cannot use the Host's D-Bus through /host" "$(docker exec lookout node -e "$BUS" 2>&1)" 'error E|AccessDenied|AppArmor'
VOLUME=$(docker volume inspect -f '{{.Mountpoint}}' lookout_host-services-socket)
is 'the socket is 0660, root and group 65532' "$(docker exec $H stat -c '%a %u:%g' $SOCKET)" '660 0:65532'
is 'its folder is 0750, root and group 65532' "$(docker exec $H stat -c '%a %u:%g' /run/lookout-host-services)" '750 0:65532'
PY='import socket,sys
s=socket.socket(socket.AF_UNIX)
try: s.connect(sys.argv[1]); print("CONNECTED")
except OSError as e: print("refused", e.strerror)'
HPID=$(docker inspect -f '{{.State.Pid}}' $H)
for path in "$VOLUME/helper.sock" "/proc/$HPID/root$SOCKET"; do
  has "an unprivileged Host user cannot open it at ${path%%/_data*}" "$(setpriv --reuid=lookout-probe-user --regid=nogroup --clear-groups python3 -c "$PY" "$path")" '^refused'
done
other() { docker run --rm --network none "$@" 2>&1; }
has 'another Container does not have it, as root' "$(other --user 0:0 --entrypoint node lookout:pen-test -e "$RAW" $SOCKET)" '^error ENOENT'
has 'another Container as UID 65532 with the Host root cannot open it' "$(other --user 65532:65532 -v /:/host:ro --entrypoint node lookout:pen-test -e "$RAW" "/host$VOLUME/helper.sock")" '^error EACCES'
has 'nor can one as UID 1000' "$(other --user 1000:1000 -v /:/host:ro --entrypoint node lookout:pen-test -e "$RAW" "/host$VOLUME/helper.sock")" '^error EACCES'

# --- Protected Host Services, asked of the helper directly -------------------------------------
P='"code":"protected"'
for name in docker containerd dbus polkit ssh systemd-journald systemd-logind systemd-networkd \
  systemd-resolved user@1000 getty@tty1 serial-getty@ttyS0 rescue emergency debug-shell; do
  if [ "$(systemctl show -p LoadState --value $name.service)" != loaded ]; then
    printf 'note  %s is not installed here\n' "$name"
    continue
  fi
  for action in stop restart start; do refused $action $name.service 'by name' "$P"; done
done
refused stop sshd.service 'alias of ssh' "$P"
# Aliases whose own spelling is on no list: only systemd's name for them is.
refused stop dbus-org.freedesktop.login1.service 'alias of systemd-logind' "$P"
refused stop lookout-probe-guarded.service 'LOOKOUT_PROTECTED_SERVICES' "$P"
refused stop lookout-probe-guarded-alias.service 'alias of a protected one' "$P"
refused stop lookout-probe-base.service 'a protected one depends on it' "$P.*also stop lookout-probe-guarded"
refused restart lookout-probe-base.service 'a protected one depends on it' "$P.*lookout-probe-guarded"
refused start lookout-probe-conflict.service 'it conflicts with a protected one' "$P.*lookout-probe-guarded"
refused stop lookout-probe-off.service 'powers off the Host when it ends' "$P.*power off"
for name in systemd-poweroff systemd-reboot; do refused start $name.service 'takes the Host down' "$P"; done
refused start 'lookout-probe-run@anything.service' 'an instance nothing asks for' "$P"
[ -e /run/lookout-probe-anything ] && bad 'the instance did not run' 'it did' || ok 'the instance did not run'
is 'every protected one still runs' "$(for u in docker containerd dbus ssh systemd-logind lookout-probe-guarded lookout-probe-base lookout-probe-off; do active $u.service; done | sort -u)" active

# --- Requests it does not understand -----------------------------------------------------------
B='"code":"bad-request"'
for line in '' 'x' '[]' 'null' '{}' '{"op":"enable","name":"cron.service"}' \
  '{"op":"action","action":"kill","name":"cron.service"}' \
  '{"op":"action","action":"stop","name":"cron.service","mode":"replace"}' \
  '{"op":"action","action":"stop","name":"cron.socket"}' \
  '{"op":"action","action":"stop","name":"../cron.service"}' \
  '{"op":"action","action":"stop","name":"cron.service\u0000x.service"}' \
  '{"op":"action","action":["stop"],"name":"cron.service"}' \
  '{"op":"list"}' '{"op":"list","known":["docker.socket"]}'; do
  has "helper refuses the request '$line'" "$(ask "$line")" "$B"
done
has 'an oversized request (1 MiB) is refused' "$(docker exec lookout node -e "$RAW s.write('x'.repeat(1<<20)+'\n')" $SOCKET)" "$B|error EPIPE|error ECONNRESET"
has 'a request that never ends is refused after 5 s' "$(docker exec lookout node -e "$RAW s.write('{');setInterval(()=>s.write(' '),500)" $SOCKET)" "$B"
FLOOD='const net=require("net");let n=0;for(let i=0;i<200;i++){const s=net.connect(process.argv[1]);s.on("error",()=>{});s.on("close",()=>n++);s.resume();s.write("{")}setTimeout(()=>{console.log("closed "+n);process.exit()},13000)'
has '200 slow connections at once are all closed' "$(docker exec lookout node -e "$FLOOD" $SOCKET)" '^closed 200$'
has 'the helper still answers afterwards' "$(ask '{"op":"list","known":[]}')" '^\{"ok":true'
is 'and never restarted' "$(docker inspect -f '{{.RestartCount}} {{.State.Pid}}' $H)" "0 $HPID"

# --- Through Lookout, as the operator ------------------------------------------------------------
URL=http://127.0.0.1:7777
JAR=$(mktemp)
api() { m=$1; path=$2; shift 2; curl -s -b "$JAR" -c "$JAR" -X "$m" -w ' %{http_code}' "$@" "$URL$path"; }
post() { api POST "/api/host-services/$1" -H "Origin: $URL"; }
has 'the list needs a session' "$(api GET /api/host-services)" ' 401$'
has 'an action needs a session' "$(post lookout-probe-plain.service/stop)" ' 401$'
sign_in() { has "$1" "$(api POST /api/login -H "Origin: $URL" -H 'Content-Type: application/json' -d "{\"password\":\"$PASSWORD\"}")" ' 20[0-9]$'; }
sign_in 'signing in'
has 'an action needs a matching Origin' "$(api POST /api/host-services/lookout-probe-plain.service/stop -H 'Origin: http://evil.example')" ' 403$'
has 'a protected one is refused' "$(post sshd.service/stop)" ' (403|404)$'
has 'an unknown one is not found' "$(post no-such-thing.service/stop)" ' 404$'
has 'only three actions exist' "$(post lookout-probe-plain.service/kill)" ' (400|404)$'
has 'the list says the helper is on' "$(api GET /api/host-services)" '"helper":"ok".* 200$'

# Stop, use the socket, start again (PRD section 15.4, 2).
knock() { python3 -c 'import socket
try: print(socket.create_connection(("127.0.0.1",9119),3).recv(9).decode().strip())
except OSError as e: print(e.strerror)'; }
is 'the socket-activated service answers' "$(knock)" hello
has 'Lookout stops it' "$(post lookout-probe-web.service/stop)" ' 200$'
is 'its socket is refused when next used' "$(knock)" 'Connection refused'
sleep 2
is 'and it stays stopped, service and socket' "$(active lookout-probe-web.service) $(active lookout-probe-web.socket)" 'inactive inactive'
is 'it is still enabled' "$(systemctl is-enabled lookout-probe-web.service)" enabled
docker restart lookout lookout-host-services >/dev/null
for _ in $(seq 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' lookout)" = healthy ] && break; sleep 1; done
sign_in 'signing in again (a restart ends every session)'
has 'it stays listed, stopped, after both Containers restart' "$(api GET /api/host-services)" '"name":"lookout-probe-web.service"[^}]*"state":"stopped"'
has 'Lookout starts it' "$(post lookout-probe-web.service/start)" ' 200$'
is 'Start brought back both' "$(active lookout-probe-web.service) $(active lookout-probe-web.socket) $(knock)" 'active active hello'
has 'Lookout restarts it' "$(post lookout-probe-web.service/restart)" ' 200$'
is 'and it answers' "$(knock)" hello
has "asked by an alias, the helper answers with systemd's own name" "$(act stop lookout-probe-alias.service)" '^\{"ok":true,"name":"lookout-probe-plain.service","state":"stopped"'
is 'and that service stopped' "$(active lookout-probe-plain.service)" inactive
has 'an installed service that was not running can be started (accepted, ADR-0019)' "$(act start lookout-probe-idle.service)" '^\{"ok":true'

# --- The helper gone -----------------------------------------------------------------------------
docker stop $H >/dev/null
sleep 3 # Lookout keeps a list for 2 s.
has 'without the helper the list still answers, and says so' "$(api GET /api/host-services)" '"helper":"unreachable".*lookout-probe-guarded.* 200$'
has 'and an action is refused' "$(post lookout-probe-idle.service/stop)" ' 503$'
docker start $H >/dev/null
is "raw D-Bus names never reach the reader" "$(api GET /api/host-services | grep -c 'org\.freedesktop')" 0

# Left stopped for `after-reboot`.
sleep 3
has 'stopped for the reboot check' "$(post lookout-probe-web.service/stop)" ' 200$'
docker exec $H cat /sys/fs/cgroup/memory.current 2>/dev/null | awk '{printf "note  helper memory: %.1f MiB\n", $1/1048576}'
rm -f "$JAR"
[ $FAILED = 0 ] && echo 'All passed.' || echo 'Something failed.'
exit $FAILED
