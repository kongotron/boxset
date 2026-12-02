#!/usr/bin/env bash
# Throwaway test VMs for the one-shot installer, run on a libvirt host over SSH.
# Each VM is a fresh cloud image with a blank 100 GB "media" disk, snapshotted as "clean"
# right after first boot so `reset` gives a brand-new machine in seconds.
#
#   scripts/vm-test.sh create  [distro]   build the VM and its clean snapshot
#   scripts/vm-test.sh reset   [distro]   roll back to clean (running)
#   scripts/vm-test.sh ip      [distro]   print its LAN address
#   scripts/vm-test.sh ssh     [distro] [cmd...]
#   scripts/vm-test.sh run     [distro] <install.sh> [answers.json]   copy + run as root
#   scripts/vm-test.sh status | destroy [distro]
#
# distro: ubuntu24 (default), ubuntu22, debian12. VMs use macvtap on the host NIC, so they get a
# LAN address reachable from other machines (but NOT from the libvirt host itself: macvtap).
set -euo pipefail

HOST=${BOXSET_VM_HOST:?set BOXSET_VM_HOST to the libvirt host (ssh name)}
NIC=${BOXSET_VM_NIC:-enp3s0}
POOL=default
CPUS=${BOXSET_VM_CPUS:-4}
RAM_MB=${BOXSET_VM_RAM:-8192}      # the "minimum" hardware tier
SYS_GB=40
MEDIA_GB=100
PUBKEY=${BOXSET_VM_PUBKEY:-$HOME/.ssh/id_ed25519_personal.pub}
KEY=${PUBKEY%.pub}
VM_USER=boxset

image_url() {
  case $1 in
    ubuntu24) echo https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img ;;
    ubuntu22) echo https://cloud-images.ubuntu.com/jammy/current/jammy-server-cloudimg-amd64.img ;;
    debian12) echo https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2 ;;
    *) echo "unknown distro: $1 (ubuntu24, ubuntu22, debian12)" >&2; exit 1 ;;
  esac
}
osinfo() { case $1 in ubuntu24) echo ubuntu24.04 ;; ubuntu22) echo ubuntu22.04 ;; debian12) echo debian12 ;; esac; }
mac() { case $1 in ubuntu24) echo 52:54:00:b0:c5:24 ;; ubuntu22) echo 52:54:00:b0:c5:22 ;; debian12) echo 52:54:00:b0:c5:12 ;; esac; }

remote() { ssh -o BatchMode=yes "$HOST" "$@"; }
v() { remote virsh -c qemu:///system "$@"; }
vm_ssh() {
  local ip; ip=$(vm_ip "$1"); shift
  ssh -i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$VM_USER@$ip" "$@"
}

vm_ip() {
  v domifaddr "boxset-$1" --source agent 2>/dev/null \
    | awk '$1!="lo" && $3=="ipv4" {sub(/\/.*/,"",$4); print $4; exit}'
}

wait_ip() {
  local i ip
  for i in $(seq 1 60); do
    ip=$(vm_ip "$1" || true)
    if [ -n "$ip" ]; then echo "$ip"; return; fi
    sleep 5
  done
  echo "no IP from the guest agent after 5 min (check: virsh console boxset-$1)" >&2; exit 1
}

wait_ssh() {
  local i
  for i in $(seq 1 60); do
    vm_ssh "$1" 'cloud-init status --wait >/dev/null 2>&1; true' 2>/dev/null && return
    sleep 5
  done
  echo "SSH never came up" >&2; exit 1
}

cmd_create() {
  local d=$1 name="boxset-$1" url base
  url=$(image_url "$d"); base="boxset-base-$d.qcow2"
  if v dominfo "$name" >/dev/null 2>&1; then echo "$name already exists (destroy it first)"; exit 1; fi

  echo "== base image"
  remote bash -s -- "$url" "$base" "$POOL" <<'REMOTE'
set -euo pipefail
url=$1 base=$2 pool=$3
V="virsh -c qemu:///system"
cache=~/.cache/boxset-vm; mkdir -p "$cache"; f="$cache/$base"
[ -s "$f" ] || { echo "downloading $url"; curl -fL --progress-bar -o "$f.part" "$url"; mv "$f.part" "$f"; }
if ! $V vol-info --pool "$pool" "$base" >/dev/null 2>&1; then
  $V vol-create-as "$pool" "$base" "$(stat -c %s "$f")" --format qcow2 >/dev/null
  $V vol-upload --pool "$pool" "$base" "$f"
  $V pool-refresh "$pool" >/dev/null
fi
REMOTE

  echo "== disks"
  v vol-create-as "$POOL" "$name-sys.qcow2" "${SYS_GB}G" --format qcow2 \
    --backing-vol "$base" --backing-vol-format qcow2 >/dev/null
  v vol-create-as "$POOL" "$name-media.qcow2" "${MEDIA_GB}G" --format qcow2 >/dev/null

  echo "== cloud-init + install"
  local ud; ud=$(mktemp)
  cat >"$ud" <<EOF
#cloud-config
hostname: $name
users:
  - name: $VM_USER
    shell: /bin/bash
    sudo: ALL=(ALL) NOPASSWD:ALL
    ssh_authorized_keys: ["$(cat "$PUBKEY")"]
package_update: true
packages: [qemu-guest-agent]
runcmd:
  - [systemctl, enable, --now, qemu-guest-agent]
EOF
  scp -q "$ud" "$HOST:/tmp/$name-user-data"; rm -f "$ud"
  remote virt-install --connect qemu:///system --name "$name" \
    --vcpus "$CPUS" --memory "$RAM_MB" --osinfo "name=$(osinfo "$d"),require=off" \
    --disk "vol=$POOL/$name-sys.qcow2,bus=virtio" \
    --disk "vol=$POOL/$name-media.qcow2,bus=virtio,serial=boxset-media" \
    --network "type=direct,source=$NIC,source.mode=bridge,model=virtio,mac=$(mac "$d")" \
    --cloud-init "user-data=/tmp/$name-user-data" \
    --import --graphics none --noautoconsole >/dev/null
  remote rm -f "/tmp/$name-user-data"

  echo "== waiting for first boot"
  local ip; ip=$(wait_ip "$d"); wait_ssh "$d"
  echo "   up at $ip"

  echo "== clean snapshot"
  # Snapshot while shut off so it is a clean disk-only state. virt-install already ejects the
  # cloud-init seed after first boot, leaving an empty CD drive, so the snapshot needs no file.
  v shutdown "$name" >/dev/null
  for _ in $(seq 1 60); do [ "$(v domstate "$name")" = "shut off" ] && break; sleep 2; done
  v snapshot-create-as "$name" clean --description "fresh-$d-blank-media-disk" >/dev/null
  v start "$name" >/dev/null
  wait_ip "$d" >/dev/null
  echo "ready: scripts/vm-test.sh ssh $d"
}

cmd_reset() {
  v snapshot-revert "boxset-$1" clean --running --force >/dev/null
  wait_ip "$1" >/dev/null; wait_ssh "$1"
  echo "boxset-$1 is back to clean at $(vm_ip "$1")"
}

cmd_run() {
  local d=$1 script=${2:?install script path} answers=${3:-}
  local ip; ip=$(vm_ip "$d")
  local scp_opts=(-i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -q)
  scp "${scp_opts[@]}" "$script" "$VM_USER@$ip:/tmp/install.sh"
  if [ -n "$answers" ]; then
    scp "${scp_opts[@]}" "$answers" "$VM_USER@$ip:/tmp/answers.json"
    vm_ssh "$d" -t 'sudo bash /tmp/install.sh --answers /tmp/answers.json'
  else
    vm_ssh "$d" -t 'sudo bash /tmp/install.sh'
  fi
}

cmd_destroy() {
  local name="boxset-$1"
  v destroy "$name" >/dev/null 2>&1 || true
  v undefine "$name" --snapshots-metadata >/dev/null 2>&1 || true
  v vol-delete --pool "$POOL" "$name-sys.qcow2" >/dev/null 2>&1 || true
  v vol-delete --pool "$POOL" "$name-media.qcow2" >/dev/null 2>&1 || true
  echo "destroyed $name (base image kept)"
}

cmd_status() {
  v list --all | awk 'NR<=2 || /boxset-/'
  for d in ubuntu24 ubuntu22 debian12; do
    ip=$(vm_ip "$d" || true); [ -n "$ip" ] && echo "boxset-$d: $ip"
  done
  true
}

action=${1:-}; shift || true
case $action in
  create)  cmd_create "${1:-ubuntu24}" ;;
  reset)   cmd_reset "${1:-ubuntu24}" ;;
  ip)      vm_ip "${1:-ubuntu24}" ;;
  ssh)     d=${1:-ubuntu24}; shift || true; vm_ssh "$d" "$@" ;;
  run)     d=$1; shift; cmd_run "$d" "$@" ;;
  destroy) cmd_destroy "${1:-ubuntu24}" ;;
  status)  cmd_status ;;
  *) sed -n '2,15p' "$0"; exit 1 ;;
esac
